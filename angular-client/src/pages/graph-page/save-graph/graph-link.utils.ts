import { GraphData } from 'src/utils/types.utils';
import { deflate, inflate } from './deflate.utils';
import { parseSavedGraph, SavedGraph, savedGraphToJson } from './saved-graph.utils';

/** downsample keeps a line's ends and one stretch's extremes however low the cap. */
const MIN_POINTS_PER_SERIES = 4;

/** Compresses a graph into URL-safe base64. */
const encodeGraph = async (graph: SavedGraph): Promise<string> => toBase64Url(await deflate(savedGraphToJson(graph)));

/** Reverses encodeGraphToFit; rejects with an Error for the user on anything else. */
export async function decodeGraph(encoded: string): Promise<SavedGraph> {
  try {
    return parseSavedGraph(await inflate(fromBase64Url(encoded)));
  } catch {
    throw new Error('This graph link is broken or incomplete.');
  }
}

/**
 * Encodes at full resolution if that fits in maxLength characters, else thins every line to a cap estimated from how
 * far over it is, lowered 10% at a time until it fits (spike #859). maxPointsPerSeries is undefined at full
 * resolution. Throws if even a few points per line don't fit.
 */
export async function encodeGraphToFit(
  graph: SavedGraph,
  maxLength: number
): Promise<{ encoded: string; maxPointsPerSeries?: number }> {
  const full = await encodeGraph(graph);
  if (full.length <= maxLength) return { encoded: full };

  const points = Math.max(...graph.series.map((line) => line.points.length));
  // Compressed size grows about linearly with the points kept; 0.9 leaves room for the estimate being off
  let cap = Math.floor(((points * maxLength) / full.length) * 0.9);
  for (;;) {
    const maxPointsPerSeries = Math.max(cap, MIN_POINTS_PER_SERIES);
    const series = graph.series.map((line) => ({ ...line, points: downsample(line.points, maxPointsPerSeries) }));
    const encoded = await encodeGraph({ ...graph, series });
    if (encoded.length <= maxLength) return { encoded, maxPointsPerSeries };
    if (maxPointsPerSeries === MIN_POINTS_PER_SERIES) throw new Error('This graph has too many lines to fit in a link.');
    cap = Math.floor(maxPointsPerSeries * 0.9);
  }
}

/** Keeps at most maxPoints: the ends, and the lowest and highest point of each stretch between, so spikes survive. */
export function downsample(points: GraphData[], maxPoints: number): GraphData[] {
  if (points.length <= maxPoints) return points;
  const buckets = Math.max(1, Math.floor((maxPoints - 2) / 2));
  const inner = points.slice(1, -1);
  const size = inner.length / buckets;
  const kept = Array.from({ length: buckets }, (_, b) => {
    const bucket = inner.slice(Math.floor(b * size), Math.floor((b + 1) * size));
    const min = bucket.reduce((low, point) => (point.y < low.y ? point : low));
    const max = bucket.reduce((high, point) => (point.y > high.y ? point : high));
    return min === max ? [min] : min.x < max.x ? [min, max] : [max, min];
  });
  return [points[0], ...kept.flat(), points.at(-1)!];
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  // In chunks: String.fromCharCode takes its bytes as arguments, and a large link would overflow the call stack
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const fromBase64Url = (encoded: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(encoded.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0));
