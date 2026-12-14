import { GraphData } from 'src/utils/types.utils';

/** What a saved graph image carries besides its pixels: enough to draw the graph again as it was saved. */
export interface SavedGraph {
  /** The graph page's heading when saved, e.g. "Run #12". */
  title: string;
  multipleYAxes: boolean;
  yMin: number | null;
  yMax: number | null;
  /** The x window shown when saved (epoch ms). */
  view: { min: number; max: number };
  /**
   * Each topic shown, with a line per value in the topic's value order (one hidden from the legend when saved is
   * empty), points sorted by time.
   */
  series: { topic: string; values: GraphData[][] }[];
}

/** The iTXt keyword the graph is stored under. */
const KEYWORD = 'argos-graph';
const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The stored form: per series, times as deltas from the previous one, which compress far better than epoch ms. */
interface Stored extends Omit<SavedGraph, 'series'> {
  version: 1;
  series: { topic: string; values: { x: number[]; y: number[] }[] }[];
}

/** Returns the PNG with the graph added as a zlib-compressed iTXt chunk just before its IEND. */
export async function embedSavedGraph(png: Uint8Array<ArrayBuffer>, graph: SavedGraph): Promise<Uint8Array<ArrayBuffer>> {
  const stored: Stored = {
    version: 1,
    ...graph,
    series: graph.series.map(({ topic, values }) => ({
      topic,
      values: values.map((points) => ({
        x: points.map((point, i) => (i === 0 ? point.x : point.x - points[i - 1].x)),
        y: points.map((point) => point.y)
      }))
    }))
  };
  const text = await transform(new TextEncoder().encode(JSON.stringify(stored)), new CompressionStream('deflate'));
  // keyword, NUL, compression flag 1 and method 0 (zlib), then an empty language tag and translated keyword
  const header = new TextEncoder().encode(KEYWORD + '\0\x01\x00\0\0');
  const end = findChunk(png, 'IEND');
  if (end === undefined) throw new Error('Not a PNG');
  return concat(png.subarray(0, end), chunk('iTXt', concat(header, text)), png.subarray(end));
}

/** The graph saved in a PNG by embedSavedGraph, or undefined if the file has none (or isn't a PNG). */
export async function readSavedGraph(file: Uint8Array<ArrayBuffer>): Promise<SavedGraph | undefined> {
  const at = findChunk(file, 'iTXt', KEYWORD);
  if (at === undefined) return undefined;
  const length = new DataView(file.buffer, file.byteOffset).getUint32(at);
  const text = file.subarray(at + 8 + KEYWORD.length + 5, at + 8 + length);
  try {
    const stored = JSON.parse(new TextDecoder().decode(await transform(text, new DecompressionStream('deflate')))) as Stored;
    const { version, series, ...rest } = stored;
    if (version !== 1) return undefined;
    return {
      ...rest,
      series: series.map(({ topic, values }) => ({
        topic,
        values: values.map(({ x, y }) => {
          let time = 0;
          return x.map((delta, i) => ({ x: (time += delta), y: y[i] }));
        })
      }))
    };
  } catch {
    return undefined; // cut short, or not our data
  }
}

/** The offset of the first whole chunk of this type (and, for text chunks, keyword), or undefined. */
function findChunk(png: Uint8Array, type: string, keyword?: string): number | undefined {
  if (png.length < 8 || SIGNATURE.some((byte, i) => png[i] !== byte)) return undefined;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  for (let at = 8; at + 12 <= png.length; ) {
    const length = view.getUint32(at);
    if (at + 12 + length > png.length) return undefined;
    const data = png.subarray(at + 8, at + 8 + length);
    if (ascii(png.subarray(at + 4, at + 8)) === type && (keyword === undefined || ascii(data).startsWith(keyword + '\0'))) {
      return at;
    }
    at += 12 + length;
  }
  return undefined;
}

function chunk(type: string, data: Uint8Array): Uint8Array<ArrayBuffer> {
  const typeAndData = concat(new TextEncoder().encode(type), data);
  const out = new Uint8Array(typeAndData.length + 8);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(typeAndData, 4);
  view.setUint32(out.length - 4, crc32(typeAndData));
  return out;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

/** The PNG spec's CRC-32 (ISO 3309), over a chunk's type and data. */
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function transform(
  bytes: Uint8Array<ArrayBuffer>,
  stream: CompressionStream | DecompressionStream
): Promise<Uint8Array> {
  const output = new Blob([bytes]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(output).arrayBuffer());
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Bytes as Latin-1 text (PNG chunk types and keywords are Latin-1). */
function ascii(bytes: Uint8Array): string {
  return String.fromCharCode(...bytes.subarray(0, 80));
}
