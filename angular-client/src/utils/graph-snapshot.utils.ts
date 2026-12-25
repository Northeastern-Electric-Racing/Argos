import type { GraphData, GraphInfo } from './types.utils';

/** One line of a graph: one of a topic's values over time, as drawn. */
export interface GraphLine {
  topic: string;
  /** Which of the topic's values the line plots: 0 for a single-value DataType. */
  index: number;
  points: GraphData[];
}

/** A graph's lines as drawn, enough to redraw it with no database behind it. */
export interface GraphSnapshot {
  title: string;
  savedAt: number;
  series: GraphLine[];
}

/**
 * The wire format, version 1: one [topic, value index, first time, time deltas, values] per line. Deltas keep repeated
 * sample periods (25, 25, 25...) as the same few bytes, which is what deflate compresses well.
 */
export interface WireSnapshot {
  v: 1;
  title: string;
  savedAt: number;
  series: WireLine[];
}

type WireLine = [topic: string, index: number, start: number, deltas: number[], values: number[]];

const FRAGMENT_KEY = 'graph=';
/** More values than any DataType carries; a larger index in a link would make a huge sparse array. */
const MAX_LINE_INDEX = 255;
/** downsample keeps a line's ends and one stretch's extremes however low the cap. */
const MIN_POINTS_PER_SERIES = 4;

/** A snapshot in the form it is saved in, whichever way: as JSON in a file or by scylla-server, or compressed. */
export function toWire(snapshot: GraphSnapshot): WireSnapshot {
  return {
    v: 1,
    title: snapshot.title,
    savedAt: snapshot.savedAt,
    series: snapshot.series.map(({ topic, index, points }) => {
      // JSON has no NaN: it would be written as null, which fromWire refuses
      const finite = points.filter(({ x, y }) => Number.isFinite(x) && Number.isFinite(y));
      return [
        topic,
        index,
        finite[0]?.x ?? 0,
        finite.slice(1).map((point, i) => point.x - finite[i].x),
        finite.map((point) => point.y)
      ];
    })
  };
}

/** Reverses toWire; throws on anything that isn't a version-1 snapshot. */
export function fromWire(wire: unknown): GraphSnapshot {
  if (!isWireSnapshot(wire)) throw new Error('Not an Argos graph');
  return {
    title: wire.title,
    savedAt: wire.savedAt,
    series: wire.series.map(([topic, index, start, deltas, values]) => {
      let x = start;
      return { topic, index, points: values.map((y, i) => ({ x: (x += i === 0 ? 0 : deltas[i - 1]), y })) };
    })
  };
}

/** Compresses a snapshot into URL-safe base64 (deflate, base64url, no padding). */
export async function encodeGraphSnapshot(snapshot: GraphSnapshot): Promise<string> {
  // A Response's body rather than a Blob's stream(), which jsdom lacks
  const compressed = new Response(JSON.stringify(toWire(snapshot))).body!.pipeThrough(new CompressionStream('deflate-raw'));
  return toBase64Url(new Uint8Array(await new Response(compressed).arrayBuffer()));
}

/** Reverses encodeGraphSnapshot; throws on anything that isn't a version-1 snapshot. */
export async function decodeGraphSnapshot(encoded: string): Promise<GraphSnapshot> {
  const json = new Response(fromBase64Url(encoded)).body!.pipeThrough(new DecompressionStream('deflate-raw'));
  return fromWire(await new Response(json).json());
}

function isWireSnapshot(value: unknown): value is WireSnapshot {
  if (typeof value !== 'object' || value === null) return false;
  const { v, title, savedAt, series } = value as Record<string, unknown>;
  return (
    v === 1 && typeof title === 'string' && Number.isFinite(savedAt) && Array.isArray(series) && series.every(isWireLine)
  );
}

function isWireLine(value: unknown): value is WireLine {
  if (!Array.isArray(value) || value.length !== 5) return false;
  const [topic, index, start, deltas, values] = value;
  return (
    typeof topic === 'string' &&
    Number.isInteger(index) &&
    index >= 0 &&
    index <= MAX_LINE_INDEX &&
    Number.isFinite(start) &&
    isNumbers(deltas) &&
    isNumbers(values) &&
    deltas.length === Math.max(values.length - 1, 0)
  );
}

const isNumbers = (value: unknown): value is number[] => Array.isArray(value) && value.every(Number.isFinite);

/**
 * Encodes at full resolution if that fits in maxLength characters, else downsamples every line to a cap estimated
 * from how far over it is, lowered 10% at a time until it fits. maxPointsPerSeries is undefined at full resolution.
 * Throws if even a few points per line don't fit (too many lines).
 */
export async function encodeGraphSnapshotToFit(
  snapshot: GraphSnapshot,
  maxLength: number
): Promise<{ encoded: string; maxPointsPerSeries?: number }> {
  const full = await encodeGraphSnapshot(snapshot);
  if (full.length <= maxLength) return { encoded: full };

  const points = Math.max(...snapshot.series.map((s) => s.points.length));
  // Compressed size grows about linearly with the points kept; 0.9 leaves room for the estimate being off
  let cap = Math.floor(((points * maxLength) / full.length) * 0.9);
  for (;;) {
    cap = Math.max(cap, MIN_POINTS_PER_SERIES);
    const capped = cap;
    const encoded = await encodeGraphSnapshot({
      ...snapshot,
      series: snapshot.series.map((s) => ({ ...s, points: downsample(s.points, capped) }))
    });
    if (encoded.length <= maxLength) return { encoded, maxPointsPerSeries: cap };
    if (cap === MIN_POINTS_PER_SERIES) throw new Error('Too many lines to fit in a link');
    cap = Math.floor(cap * 0.9);
  }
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

/**
 * A snapshot's lines back as the graph takes them: one entry per topic, with its values' lines at their indexes. A
 * line hidden when the link was copied leaves a gap, so the lines after it keep their labels.
 */
export function snapshotToGraphInfo(snapshot: GraphSnapshot): GraphInfo[] {
  const topics = new Map<string, GraphData[][]>();
  for (const { topic, index, points } of snapshot.series) {
    const lines = topics.get(topic) ?? [];
    lines[index] = points;
    topics.set(topic, lines);
  }
  return Array.from(topics, ([label, data]) => ({ label, data }));
}

/** The link to share: the page without its query, and the payload after #, which browsers never send to the server. */
export function buildGraphLink(pageUrl: string, encoded: string): string {
  const url = new URL(pageUrl);
  return `${url.origin}${url.pathname}#${FRAGMENT_KEY}${encoded}`;
}

/** The payload of a graph link's fragment (with or without its #), or undefined if it isn't one. */
export function readGraphFragment(hash: string): string | undefined {
  const fragment = hash.replace(/^#/, '');
  return fragment.startsWith(FRAGMENT_KEY) ? fragment.slice(FRAGMENT_KEY.length) : undefined;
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
