import type { GraphData, GraphInfo } from './types.utils';

/** A graph's series as drawn, enough to redraw it with no database behind it. */
export interface GraphSnapshot {
  title: string;
  savedAt: number;
  /** Labelled as the graph labels them: the topic, a space, the value's index. */
  series: { label: string; points: GraphData[] }[];
}

/**
 * The wire format, version 1: one [label, first time, time deltas, values] per series. Deltas keep repeated sample
 * periods (25, 25, 25...) as the same few bytes, which is what deflate compresses well.
 */
interface WireSnapshot {
  v: 1;
  title: string;
  savedAt: number;
  series: [label: string, start: number, deltas: number[], values: number[]][];
}

const FRAGMENT_KEY = 'graph=';
const STORAGE_KEY = 'argos.savedGraphs';

/** Compresses a snapshot into URL-safe base64 (deflate, base64url, no padding). */
export async function encodeGraphSnapshot(snapshot: GraphSnapshot): Promise<string> {
  const wire: WireSnapshot = {
    v: 1,
    title: snapshot.title,
    savedAt: snapshot.savedAt,
    series: snapshot.series.map(({ label, points }) => [
      label,
      points[0]?.x ?? 0,
      points.slice(1).map((point, i) => point.x - points[i].x),
      points.map((point) => point.y)
    ])
  };
  const bytes = await pipe(new TextEncoder().encode(JSON.stringify(wire)), new CompressionStream('deflate-raw'));
  return toBase64Url(bytes);
}

/** Reverses encodeGraphSnapshot; throws on anything that isn't a version-1 snapshot. */
export async function decodeGraphSnapshot(encoded: string): Promise<GraphSnapshot> {
  const bytes = await pipe(fromBase64Url(encoded), new DecompressionStream('deflate-raw'));
  const wire = JSON.parse(new TextDecoder().decode(bytes)) as WireSnapshot;
  if (wire?.v !== 1 || !Array.isArray(wire.series)) throw new Error('Not an Argos graph link');
  return {
    title: wire.title,
    savedAt: wire.savedAt,
    series: wire.series.map(([label, start, deltas, values]) => {
      let x = start;
      return { label, points: values.map((y, i) => ({ x: (x += i === 0 ? 0 : deltas[i - 1]), y })) };
    })
  };
}

/**
 * Encodes at full resolution if that fits in maxLength characters, else downsamples every series to the most points
 * that fit. maxPointsPerSeries is undefined at full resolution.
 */
export async function encodeGraphSnapshotToFit(
  snapshot: GraphSnapshot,
  maxLength: number
): Promise<{ encoded: string; maxPointsPerSeries?: number }> {
  const full = await encodeGraphSnapshot(snapshot);
  if (full.length <= maxLength) return { encoded: full };

  const at = (cap: number) =>
    encodeGraphSnapshot({ ...snapshot, series: snapshot.series.map((s) => ({ ...s, points: downsample(s.points, cap) })) });
  // Halve until it fits, then search between the fitting cap and the one before it
  let high = Math.max(...snapshot.series.map((s) => s.points.length));
  let low = Math.floor(high / 2);
  let best = await at(low);
  while (best.length > maxLength && low > 4) {
    high = low;
    low = Math.floor(low / 2);
    best = await at(low);
  }
  while (high - low > Math.max(8, low / 20)) {
    const mid = Math.floor((low + high) / 2);
    const encoded = await at(mid);
    if (encoded.length <= maxLength) [low, best] = [mid, encoded];
    else high = mid;
  }
  return { encoded: best, maxPointsPerSeries: low };
}

/**
 * Keeps at most maxPoints: the first and last, and the lowest and highest point of each of the buckets between, in
 * time order, so spikes survive.
 */
export function downsample(points: GraphData[], maxPoints: number): GraphData[] {
  if (points.length <= maxPoints) return points;
  const buckets = Math.max(1, Math.floor((maxPoints - 2) / 2));
  const inner = points.slice(1, -1);
  const size = inner.length / buckets;
  const kept = [points[0]];
  for (let b = 0; b < buckets; b++) {
    const bucket = inner.slice(Math.floor(b * size), Math.floor((b + 1) * size));
    if (bucket.length === 0) continue;
    let [min] = bucket;
    let max = min;
    for (const point of bucket) {
      if (point.y < min.y) min = point;
      if (point.y > max.y) max = point;
    }
    kept.push(...(min === max ? [min] : min.x < max.x ? [min, max] : [max, min]));
  }
  kept.push(points.at(-1)!);
  return kept;
}

/** A snapshot's series back as the graph takes them: one entry per topic, with its values' lines in index order. */
export function snapshotToGraphInfo(snapshot: GraphSnapshot): GraphInfo[] {
  const topics = new Map<string, GraphData[][]>();
  for (const { label, points } of snapshot.series) {
    const split = label.lastIndexOf(' ');
    const topic = label.slice(0, split);
    const lines = topics.get(topic) ?? [];
    lines[Number(label.slice(split + 1))] = points;
    topics.set(topic, lines);
  }
  return Array.from(topics, ([label, data]) => ({ label, data }));
}

/** The link to share: the page without its query, and the payload after #, which browsers never send to the server. */
export function buildGraphLink(pageUrl: string, encoded: string): string {
  const url = new URL(pageUrl);
  return `${url.origin}${url.pathname}#${FRAGMENT_KEY}${encoded}`;
}

/** The payload of a graph link's fragment (location.hash), or undefined if it isn't one. */
export function readGraphFragment(hash: string): string | undefined {
  const fragment = hash.replace(/^#/, '');
  return fragment.startsWith(FRAGMENT_KEY) ? fragment.slice(FRAGMENT_KEY.length) : undefined;
}

/** A graph kept in local storage: its link's payload, still compressed, so a long Run takes kilobytes, not megabytes. */
export interface SavedGraph {
  title: string;
  savedAt: number;
  encoded: string;
}

/**
 * Keeps a graph in local storage, so it stays after its link is closed; a graph already kept isn't added again.
 * Throws if local storage is full.
 */
export function saveGraph(snapshot: GraphSnapshot, encoded: string): void {
  const saved = loadSavedGraphs();
  if (saved.some((graph) => graph.title === snapshot.title && graph.savedAt === snapshot.savedAt)) return;
  const graph: SavedGraph = { title: snapshot.title, savedAt: snapshot.savedAt, encoded };
  localStorage.setItem(STORAGE_KEY, JSON.stringify([...saved, graph]));
}

export function loadSavedGraphs(): SavedGraph[] {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

async function pipe(
  bytes: Uint8Array<ArrayBuffer>,
  transform: CompressionStream | DecompressionStream
): Promise<Uint8Array> {
  const source = new ReadableStream<BufferSource>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    }
  });
  return new Uint8Array(await new Response(source.pipeThrough(transform)).arrayBuffer());
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  // In chunks: String.fromCharCode takes its bytes as arguments, and a large link would overflow the call stack
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(encoded: string): Uint8Array<ArrayBuffer> {
  const binary = atob(encoded.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}
