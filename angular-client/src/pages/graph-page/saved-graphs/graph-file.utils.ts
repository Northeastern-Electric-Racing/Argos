import { thin } from 'src/utils/thin.utils';
import { packTile, Samples } from './tile-codec.utils';

/** One line to save: a topic's nth value (most topics have one), with its samples. */
export type GraphLine = Samples & { topic: string; unit: string; index: number };

/**
 * A run of a line's consecutive samples at one level, and where its bytes are in the file (from the first tile's).
 * `first` is its first sample's time, which finds the tiles a view needs.
 */
export type Tile = { first: number; count: number; offset: number; bytes: number };

/** A line at one level of detail: every sample (bucketMs 0), or the thinned copy with at most four a bucketMs. */
export type Level = { bucketMs: number; samples: number; tiles: Tile[] };

/** A saved line's levels, finest first: levels[0] is every sample as saved, the last is the coarsest copy. */
export type SavedLineLevels = { topic: string; unit: string; index: number; levels: Level[] };

export type GraphFileInfo = {
  name: string;
  /** When it was saved, in epoch ms. */
  savedAt: number;
  /** What was graphed, as the page's header named it (e.g. "Run #3"). */
  source: string;
};

export type GraphFileHeader = GraphFileInfo & {
  /** The earliest and latest sample times. */
  start: number;
  end: number;
  lines: SavedLineLevels[];
};

/**
 * A saved graph file: MAGIC, the header's length, the header as JSON, then the tiles, coarsest level first and each
 * level in time order. So opening reads the start of the file, and any view's tiles sit together, one read each, as
 * in the map's PMTiles.
 */
const MAGIC = 'ARGOSGR1';
/** MAGIC and the header's length, padded so that the tiles start on a multiple of 8 bytes. */
export const PREAMBLE_BYTES = 16;

/** Copies get coarser until one is this small: enough to draw a whole Run roughly while finer tiles load. */
const COARSEST_SAMPLES = 1024;
/** Each copy's buckets are this many times wider than the last, so all of a line's copies add up to under 2/3 of it. */
const LEVEL_STEP = 4;
/** The first copy's buckets hold 8 to 16 samples, of which it keeps up to 4. */
const FIRST_BUCKET_SAMPLES = 8;
/** Buckets in a tile of a thinned copy (up to 4 samples each), and first-copy buckets in a tile of every sample. */
const THINNED_TILE_BUCKETS = 256;
const FULL_TILE_BUCKETS = 128;

/** The usual interval between a line's samples: the median of up to ~1,000 spread along it, so gaps don't stretch it. */
function typicalInterval(times: Float64Array): number {
  const step = Math.max(1, Math.floor(times.length / 1000));
  const intervals: number[] = [];
  for (let i = step; i < times.length; i += step) intervals.push(times[i] - times[i - 1]);
  intervals.sort((a, b) => a - b);
  return intervals[intervals.length >> 1] ?? 0;
}

/** At most four samples of every `bucketMs`, counted from `origin` so that coarser buckets are whole finer ones. */
function thinned({ times, values }: Samples, bucketMs: number, origin: number): Samples {
  const kept: number[] = [];
  thin(times, values, { bucketOf: (time) => Math.floor((time - origin) / bucketMs) }, (i) => kept.push(i));
  return { times: Float64Array.from(kept, (i) => times[i]), values: Float64Array.from(kept, (i) => values[i]) };
}

/** Where to cut a level into tiles: on a grid of `tileMs` that every line shares, so a view's tiles sit together. */
function tileStarts(times: Float64Array, tileMs: number, origin: number): number[] {
  const starts: number[] = [];
  let tile = -1;
  times.forEach((time, i) => {
    const at = Math.floor((time - origin) / tileMs);
    if (at !== tile) starts.push(i);
    tile = at;
  });
  return starts;
}

type LevelSamples = { bucketMs: number; tileMs: number; samples: Samples };

/** A line's levels: every sample, then ever coarser copies, each thinned from the one before (the same as from all). */
function levelsOf(line: Samples, origin: number): LevelSamples[] {
  const { times } = line;
  const interval = typicalInterval(times) || 1;
  let bucketMs = 2 ** Math.ceil(Math.log2(FIRST_BUCKET_SAMPLES * interval));
  const levels: LevelSamples[] = [{ bucketMs: 0, tileMs: bucketMs * FULL_TILE_BUCKETS, samples: line }];
  const span = (times.at(-1) ?? 0) - (times[0] ?? 0);
  let finest = line;
  while (finest.times.length > COARSEST_SAMPLES && bucketMs < span) {
    const samples = thinned(finest, bucketMs, origin);
    // Uneven sampling can leave a copy nearly as big as the last one; a coarser one is worth more
    if (samples.times.length <= finest.times.length / 2) {
      levels.push({ bucketMs, tileMs: bucketMs * THINNED_TILE_BUCKETS, samples });
      finest = samples;
    }
    bucketMs *= LEVEL_STEP;
  }
  return levels;
}

/** Samples in time order (samples at the same time stay in the order given), as the graph draws them. */
function inTimeOrder(line: GraphLine): GraphLine {
  const { times, values } = line;
  if (times.every((time, i) => i === 0 || times[i - 1] <= time)) return line;
  const order = Array.from(times.keys()).sort((a, b) => times[a] - times[b]);
  return { ...line, times: Float64Array.from(order, (i) => times[i]), values: Float64Array.from(order, (i) => values[i]) };
}

/**
 * Writes a graph as a file of its samples and ever coarser copies of them (see MAGIC). `pause` runs between lines, so
 * a caller can let the page draw while a long graph is written.
 */
export async function writeGraphFile(
  info: GraphFileInfo,
  given: readonly GraphLine[],
  pause?: () => Promise<unknown>
): Promise<Blob> {
  const lines = given.map(inTimeOrder);
  const filled = lines.filter(({ times }) => times.length > 0);
  const start = filled.length ? Math.min(...filled.map(({ times }) => times[0])) : 0;
  const end = filled.length ? Math.max(...filled.map(({ times }) => times.at(-1)!)) : 0;

  const packed: { bucketMs: number; tile: Tile; content: Uint8Array }[] = [];
  const header: GraphFileHeader = { ...info, start, end, lines: [] };
  for (const line of lines) {
    const { topic, unit, index } = line;
    const levels = levelsOf(line, start).map(({ bucketMs, tileMs, samples }): Level => {
      const { times, values } = samples;
      const starts = tileStarts(times, tileMs, start);
      const tiles = starts.map((from, i): Tile => {
        const to = starts[i + 1] ?? times.length;
        const content = packTile(times.subarray(from, to), values.subarray(from, to));
        const tile = { first: times[from], count: to - from, offset: 0, bytes: content.byteLength };
        packed.push({ bucketMs, tile, content });
        return tile;
      });
      return { bucketMs, samples: times.length, tiles };
    });
    header.lines.push({ topic, unit, index, levels });
    await pause?.();
  }

  // Coarsest first, and every sample (bucketMs 0) last; a stable sort keeps lines in order at the same time
  packed.sort((a, b) => b.bucketMs - a.bucketMs || a.tile.first - b.tile.first);
  let offset = 0;
  for (const { tile } of packed) {
    tile.offset = offset;
    offset += tile.bytes;
  }

  const json = new TextEncoder().encode(JSON.stringify(header));
  // Spaces after JSON are allowed, so they pad it to a multiple of 8
  const headerBytes = new Uint8Array(Math.ceil(json.length / 8) * 8).fill(0x20);
  headerBytes.set(json);
  const preamble = new Uint8Array(PREAMBLE_BYTES);
  new TextEncoder().encodeInto(MAGIC, preamble);
  new DataView(preamble.buffer).setUint32(MAGIC.length, headerBytes.length, true);
  return new Blob([preamble, headerBytes, ...packed.map(({ content }) => content as BlobPart)]);
}

/** The length of the header that a file's first bytes announce, or undefined if they aren't a saved graph file's. */
export function headerLength(start: ArrayBuffer): number | undefined {
  if (start.byteLength < PREAMBLE_BYTES) return undefined;
  const magic = new TextDecoder().decode(new Uint8Array(start, 0, MAGIC.length));
  return magic === MAGIC ? new DataView(start).getUint32(MAGIC.length, true) : undefined;
}
