import { appRoutes } from 'src/app/app-routes';
import type { GraphData, GraphInfo } from './types.utils';

/** One line of a graph: one of a topic's values over time. */
export interface SavedLine {
  topic: string;
  /** Which of the topic's values the line plots: 0 for a single-value DataType. */
  index: number;
  points: GraphData[];
}

/** A graph as saved, whichever way: its lines and view, enough to redraw it with no database behind it. */
export interface SavedGraph {
  title: string;
  savedAt: number;
  multipleYAxes: boolean;
  yMin: number | null;
  yMax: number | null;
  lines: SavedLine[];
}

/** Repeated sample periods (25, 25, 25...) stay the same few bytes as deltas, which deflate compresses well. */
type JsonLine = [topic: string, index: number, start: number, deltas: number[], values: number[]];

/** The one stored form, version 1: a file and scylla-server hold it as JSON, a link and a picture compressed. */
export interface SavedGraphJson extends Omit<SavedGraph, 'lines'> {
  v: 1;
  lines: JsonLine[];
}

/** A saved file's name: argos-graph-<time>.<extension>. */
export const graphFileName = (extension: string): string =>
  // Joined rather than a template literal: tw-lint reads "graph-${" as a built h-* class
  'argos-graph-' + new Date().toISOString().replace(/[:.]/g, '-') + '.' + extension;

/** More values than any DataType carries; a larger index would make a huge sparse array. */
const MAX_INDEX = 255;
/** downsample keeps a line's ends and one stretch's extremes however low the cap. */
const MIN_POINTS = 4;
const FRAGMENT_KEY = 'graph=';

export const toSavedJson = (graph: SavedGraph): SavedGraphJson => ({
  ...graph,
  v: 1,
  lines: graph.lines.map(({ topic, index, points }) => {
    const finite = points.filter(({ x, y }) => Number.isFinite(x) && Number.isFinite(y));
    return [
      topic,
      index,
      finite[0]?.x ?? 0,
      finite.slice(1).map((point, i) => point.x - finite[i].x),
      finite.map((point) => point.y)
    ];
  })
});

/** Reverses toSavedJson; throws on anything else. */
export function fromSavedJson(value: unknown): SavedGraph {
  if (!isSavedJson(value)) throw new Error('Not a saved Argos graph');
  const { title, savedAt, multipleYAxes, yMin, yMax } = value;
  const lines = value.lines.map(([topic, index, start, deltas, values]) => {
    let x = start;
    return { topic, index, points: values.map((y, i) => ({ x: (x += i === 0 ? 0 : deltas[i - 1]), y })) };
  });
  return { title, savedAt, multipleYAxes, yMin, yMax, lines };
}

function isSavedJson(value: unknown): value is SavedGraphJson {
  const { v, title, savedAt, multipleYAxes, yMin, yMax, lines } = (value ?? {}) as Record<string, unknown>;
  const isLimit = (limit: unknown) => limit === null || Number.isFinite(limit);
  return (
    v === 1 &&
    typeof title === 'string' &&
    Number.isFinite(savedAt) &&
    typeof multipleYAxes === 'boolean' &&
    isLimit(yMin) &&
    isLimit(yMax) &&
    Array.isArray(lines) &&
    lines.every(isJsonLine)
  );
}

function isJsonLine(value: unknown): value is JsonLine {
  if (!Array.isArray(value)) return false;
  const [topic, index, start, deltas, values] = value;
  const isNumbers = (list: unknown): list is number[] => Array.isArray(list) && list.every(Number.isFinite);
  return (
    typeof topic === 'string' &&
    Number.isInteger(index) &&
    index >= 0 &&
    index <= MAX_INDEX &&
    Number.isFinite(start) &&
    isNumbers(deltas) &&
    isNumbers(values) &&
    deltas.length === Math.max(values.length - 1, 0)
  );
}

/** The graph's topics as the graph page draws them, each value's line at its index; one not saved leaves a gap. */
export function toGraphInfo(graph: SavedGraph): GraphInfo[] {
  const topics = new Map<string, GraphData[][]>();
  for (const { topic, index, points } of graph.lines) {
    const lines = topics.get(topic) ?? [];
    lines[index] = points;
    topics.set(topic, lines);
  }
  return Array.from(topics, ([label, data]) => ({ label, data }));
}

/** Compresses a graph into URL-safe base64. */
export async function encodeGraph(graph: SavedGraph): Promise<string> {
  // A Response's body rather than a Blob's stream(), which jsdom lacks
  const stream = new Response(JSON.stringify(toSavedJson(graph))).body!.pipeThrough(new CompressionStream('deflate-raw'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let binary = '';
  // In chunks: String.fromCharCode takes its bytes as arguments, and a large graph would overflow the call stack
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Reverses encodeGraph; throws on anything else. */
export async function decodeGraph(encoded: string): Promise<SavedGraph> {
  const binary = atob(encoded.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  const stream = new Response(bytes).body!.pipeThrough(new DecompressionStream('deflate-raw'));
  return fromSavedJson(await new Response(stream).json());
}

/**
 * Encodes at full resolution if that fits in maxLength characters, else downsamples every line to a cap estimated
 * from how far over it is, lowered 10% at a time until it fits; `cutTo` is the cap, undefined at full resolution.
 * Throws if even a few points per line don't fit.
 */
export async function encodeGraphToFit(graph: SavedGraph, maxLength: number): Promise<{ encoded: string; cutTo?: number }> {
  let encoded = await encodeGraph(graph);
  const most = Math.max(...graph.lines.map(({ points }) => points.length));
  let cap = Math.floor((most * maxLength) / encoded.length);
  let cutTo: number | undefined;
  while (encoded.length > maxLength) {
    if (cap < MIN_POINTS) throw new Error('Too many lines to fit in a link');
    cap = Math.floor(cap * 0.9);
    const points = Math.max(cap, MIN_POINTS);
    const lines = graph.lines.map((line) => ({ ...line, points: downsample(line.points, points) }));
    encoded = await encodeGraph({ ...graph, lines });
    cutTo = points;
  }
  return { encoded, cutTo };
}

/** Keeps at most maxPoints: the ends, and the lowest and highest of each stretch between, so spikes survive. */
export function downsample(points: GraphData[], maxPoints: number): GraphData[] {
  if (points.length <= maxPoints) return points;
  const inner = points.slice(1, -1);
  const size = inner.length / Math.max(1, Math.floor((maxPoints - 2) / 2));
  const kept = [points[0]];
  for (let from = 0; Math.round(from) < inner.length; from += size) {
    const stretch = inner.slice(Math.round(from), Math.round(from + size));
    const low = stretch.reduce((a, b) => (b.y < a.y ? b : a));
    const high = stretch.reduce((a, b) => (b.y > a.y ? b : a));
    kept.push(...(low === high ? [low] : low.x < high.x ? [low, high] : [high, low]));
  }
  kept.push(points.at(-1)!);
  return kept;
}

/** A link to the graph page with the graph after its #, which browsers never send to the server. */
export const graphLink = (pageUrl: string, encoded: string): string =>
  `${new URL(appRoutes.graphRoute(), pageUrl).href}#${FRAGMENT_KEY}${encoded}`;

/** The encoded graph in a link's fragment, or undefined if it isn't a graph link. */
export const readGraphFragment = (fragment: string | null): string | undefined =>
  fragment?.startsWith(FRAGMENT_KEY) ? fragment.slice(FRAGMENT_KEY.length) : undefined;

// A PNG is an 8-byte signature, then chunks of [data length, 4-letter type, data, CRC]. The graph goes in a tEXt
// chunk before the last one, IEND, which every PNG ends with and which is always 12 bytes. Readers skip the chunk.
const PNG_KEYWORD = 'argos-graph\0';
const IEND_LENGTH = 12;

/** Adds an encoded graph to a PNG. */
export function embedInPng(png: Uint8Array, encoded: string): Uint8Array<ArrayBuffer> {
  const typeAndData = new TextEncoder().encode('tEXt' + PNG_KEYWORD + encoded);
  const at = png.length - IEND_LENGTH;
  const out = new Uint8Array(png.length + typeAndData.length + 8);
  const view = new DataView(out.buffer);
  out.set(png.subarray(0, at));
  view.setUint32(at, typeAndData.length - 4);
  out.set(typeAndData, at + 4);
  view.setUint32(at + 4 + typeAndData.length, crc32(typeAndData));
  out.set(png.subarray(at), at + 8 + typeAndData.length);
  return out;
}

/** Reads a graph saved as a file or a picture; throws an Error that says what is wrong. */
export async function readGraphFile(file: Blob): Promise<SavedGraph> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  // One character per byte, so the graph's chunk is found as text
  const text = new TextDecoder('latin1').decode(bytes);
  if (text.startsWith('PNG', 1)) {
    const at = text.lastIndexOf('tEXt' + PNG_KEYWORD);
    if (at === -1) throw new Error('This picture holds no graph');
    const length = new DataView(bytes.buffer).getUint32(at - 4);
    return decodeGraph(text.slice(at + 4 + PNG_KEYWORD.length, at + 4 + length));
  }
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error('Not a saved Argos graph');
  }
  return fromSavedJson(json);
}

/** The PNG spec's CRC-32, over a chunk's type and data. */
function crc32(bytes: Uint8Array): number {
  let crc = -1;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ -1) >>> 0;
}
