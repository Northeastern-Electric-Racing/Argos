import { Signal, signal } from '@angular/core';
import { timeIndex } from 'src/utils/array.utils';
import { GraphFileHeader, headerLength, Level, PREAMBLE_BYTES, SavedLineLevels, Tile } from './graph-file.utils';
import { Samples, unpackTile } from './tile-codec.utils';

/** Reads bytes [start, end) of a saved graph file, wherever it is kept; an end past the file's stops there. */
export type ByteSource = (start: number, end: number) => Promise<ArrayBuffer>;

/** Reads from a Blob, such as one in IndexedDB or a chosen file, without loading the rest of it. */
export const blobSource =
  (blob: Blob): ByteSource =>
  (start, end) =>
    blob.slice(start, end).arrayBuffer();

/** The time shown, in epoch ms, and the pixels it is shown across. */
export type TimeView = { min: number; max: number; width: number };

/** A saved line as loaded for a view: the samples around it, and whether they are all of them (none thinned out). */
export type ShownLine = Samples & {
  topic: string;
  index: number;
  whole: boolean;
  /** How many samples were saved in the view, to within a tile's unevenness when they aren't all loaded. */
  savedInView: number;
};

export type GraphReader = {
  readonly header: GraphFileHeader;
  /** The file's size. */
  readonly bytes: number;
  /**
   * The lines (of the topics wanted) in a view, in the best detail loaded so far. Starts loading what the view still
   * needs, if anything; `version` goes up when it has.
   */
  lines(view: TimeView, wanted?: (topic: string) => boolean): readonly ShownLine[];
  readonly version: Signal<number>;
  readonly loading: Signal<boolean>;
  /** True while the last read failed; the next view tries again. */
  readonly failed: Signal<boolean>;
  /** Resolves once nothing is loading. */
  settled(): Promise<void>;
  /** The packed bytes held, to check they stay few. */
  bytesHeld(): number;
};

/** The first read: enough for the header of a 20-minute Run of ten topics (86 kB); a longer one takes a second read. */
const FIRST_READ_BYTES = 128 * 1024;
/** Reads closer together than this become one: skipping this much costs less than another round trip. */
const MAX_READ_GAP_BYTES = 32 * 1024;
/** Tiles kept past those a view needs, so that going back to where one was needs no read. */
const SPARE_BYTES = 1024 * 1024;

const NOT_A_GRAPH = 'Not a saved graph';

/** The header, and where the tiles start. */
async function readHeader(read: ByteSource): Promise<{ header: GraphFileHeader; tilesAt: number }> {
  const start = await read(0, FIRST_READ_BYTES);
  const length = headerLength(start);
  if (length === undefined) throw new Error(NOT_A_GRAPH);
  const tilesAt = PREAMBLE_BYTES + length;
  const bytes = tilesAt <= start.byteLength ? start.slice(PREAMBLE_BYTES, tilesAt) : await read(PREAMBLE_BYTES, tilesAt);
  if (bytes.byteLength < length) throw new Error(NOT_A_GRAPH);
  return { header: JSON.parse(new TextDecoder().decode(bytes)) as GraphFileHeader, tilesAt };
}

/** The first tile that starts at or after `time` (or, with `after`, past it). */
function firstTile(tiles: readonly Tile[], time: number, after = false): number {
  const i = tiles.findIndex(({ first }) => (after ? first > time : first >= time));
  return i < 0 ? tiles.length : i;
}

/** The tiles holding the samples in [min, max] and the one either side, so a line runs on to the plot's edges. */
function tilesIn({ tiles }: Level, min: number, max: number): { from: number; to: number } {
  return { from: Math.max(0, firstTile(tiles, min) - 1), to: Math.min(tiles.length, firstTile(tiles, max, true) + 1) };
}

/** The coarsest level that still has a bucket for every pixel column, so its line draws like the full one. */
function levelFor({ levels }: SavedLineLevels, { min, max, width }: TimeView): number {
  const msPerColumn = (max - min) / width;
  const tooCoarse = levels.findIndex(({ bucketMs }) => bucketMs > msPerColumn);
  return tooCoarse < 0 ? levels.length - 1 : Math.max(0, tooCoarse - 1);
}

/** Roughly how many samples were saved up to `time`: whole tiles, and a tile's share by time of the one it falls in. */
function samplesUpTo({ tiles }: Level, time: number, end: number): number {
  let samples = 0;
  for (const [i, { first, count }] of tiles.entries()) {
    if (time <= first) break;
    const next = tiles[i + 1]?.first ?? end;
    samples += time >= next ? count : count * ((time - first) / (next - first));
  }
  return samples;
}

/** Runs of samples as one. */
function joined(runs: Samples[]): Samples {
  if (runs.length === 1) return runs[0];
  const length = runs.reduce((sum, { times }) => sum + times.length, 0);
  const all = { times: new Float64Array(length), values: new Float64Array(length) };
  let at = 0;
  for (const { times, values } of runs) {
    all.times.set(times, at);
    all.values.set(values, at);
    at += times.length;
  }
  return all;
}

/** The samples in [from, to). */
function between({ times, values }: Samples, from: number, to: number): Samples {
  const start = timeIndex(times, from);
  const end = timeIndex(times, to);
  return { times: times.subarray(start, end), values: values.subarray(start, end) };
}

/**
 * Opens a saved graph file (see writeGraphFile): reads its header and each line's coarsest copy, which stay in memory
 * to draw from at once. Everything finer is read as a view needs it and dropped after, so an open graph holds about a
 * plot's worth of samples however long its Run was.
 */
export async function openGraphFile(read: ByteSource): Promise<GraphReader> {
  const { header, tilesAt } = await readHeader(read);
  const version = signal(0);
  const loading = signal(false);
  const failed = signal(false);

  /** Packed tiles by offset, the least recently wanted first. */
  const held = new Map<number, ArrayBuffer>();
  const coarsest = header.lines.flatMap(({ levels }) => levels.at(-1)!.tiles);
  const pinned = new Set(coarsest.map(({ offset }) => offset));
  let wantedTiles: Tile[] = coarsest;
  let load: Promise<void> = Promise.resolve();

  const missingTiles = () => wantedTiles.filter(({ offset }) => !held.has(offset));

  /** Reads tiles into `held`, those next to each other in one go. */
  async function readTiles(tiles: Tile[]): Promise<void> {
    const runs: Tile[][] = [];
    for (const tile of [...tiles].sort((a, b) => a.offset - b.offset)) {
      const last = runs.at(-1)?.at(-1);
      if (last && tile.offset - (last.offset + last.bytes) <= MAX_READ_GAP_BYTES) runs.at(-1)!.push(tile);
      else runs.push([tile]);
    }
    await Promise.all(
      runs.map(async (run) => {
        const [{ offset: start }] = run;
        const last = run.at(-1)!;
        const content = await read(tilesAt + start, tilesAt + last.offset + last.bytes);
        for (const { offset, bytes } of run) held.set(offset, content.slice(offset - start, offset - start + bytes));
      })
    );
  }

  /** Drops the tiles least recently wanted, past those the view needs and SPARE_BYTES more. */
  function dropSpare(): void {
    const needed = new Set(wantedTiles.map(({ offset }) => offset));
    let spare = -SPARE_BYTES;
    for (const [offset, { byteLength }] of held) if (!needed.has(offset) && !pinned.has(offset)) spare += byteLength;
    for (const [offset, { byteLength }] of held) {
      if (spare <= 0) return;
      if (needed.has(offset) || pinned.has(offset)) continue;
      held.delete(offset);
      spare -= byteLength;
    }
  }

  /** Loads the wanted tiles, then those of the view it has since moved on to, skipping the views in between. */
  async function loadWanted(): Promise<void> {
    loading.set(true);
    try {
      for (let missing = missingTiles(); missing.length > 0; missing = missingTiles()) {
        await readTiles(missing);
        dropSpare();
        version.update((v) => v + 1);
      }
      failed.set(false);
    } catch (error) {
      console.error('A saved graph could not be read:', error);
      failed.set(true);
    } finally {
      loading.set(false);
    }
  }

  function want(tiles: Tile[]): void {
    wantedTiles = tiles;
    for (const { offset } of tiles) {
      const content = held.get(offset);
      if (!content) continue;
      held.delete(offset);
      held.set(offset, content);
    }
    if (!loading() && missingTiles().length > 0) load = loadWanted();
  }

  /** The samples of a level's tiles in [min, max], each tile not loaded yet filled in from the next coarser level. */
  function collect(levels: readonly Level[], at: number, min: number, max: number): { runs: Samples[]; whole: boolean } {
    const { tiles } = levels[at];
    const { from, to } = tilesIn(levels[at], min, max);
    const runs: Samples[] = [];
    let whole = at === 0;
    for (let i = from; i < to; i++) {
      const content = held.get(tiles[i].offset);
      if (content) {
        runs.push(unpackTile(content, tiles[i].count));
        continue;
      }
      whole = false;
      const start = tiles[i].first;
      const end = tiles[i + 1]?.first ?? Infinity;
      runs.push(...collect(levels, at + 1, start, end).runs.map((run) => between(run, start, end)));
    }
    return { runs, whole };
  }

  /** What each line last gave, reused until its tiles or their contents change, so a small pan costs nothing here. */
  const shown = new Map<SavedLineLevels, { key: string; samples: Samples; whole: boolean }>();

  function show(line: SavedLineLevels, view: TimeView): ShownLine {
    const at = levelFor(line, view);
    const { from, to } = tilesIn(line.levels[at], view.min, view.max);
    const key = `${at} ${from} ${to} ${version()}`;
    let last = shown.get(line);
    if (last?.key !== key) {
      const { runs, whole } = collect(line.levels, at, view.min, view.max);
      last = { key, samples: joined(runs), whole };
      shown.set(line, last);
    }
    const { samples, whole } = last;
    const { topic, index } = line;
    return { topic, index, ...samples, whole, savedInView: savedIn(line, samples, whole, view) };
  }

  function savedIn({ levels }: SavedLineLevels, { times }: Samples, whole: boolean, { min, max }: TimeView): number {
    if (!whole) return Math.round(samplesUpTo(levels[0], max, header.end) - samplesUpTo(levels[0], min, header.end));
    return timeIndex(times, max, true) - timeIndex(times, min);
  }

  // Before the first view: the coarsest copies, which every later view falls back on
  await readTiles(coarsest);

  const allTiles = header.lines.flatMap(({ levels }) => levels.flatMap(({ tiles }) => tiles));
  let lastView: { view: TimeView; topics: string; version: number; lines: ShownLine[] } | undefined;
  return {
    header,
    bytes: allTiles.reduce((sum, { bytes }) => sum + bytes, tilesAt),
    lines(view, wanted = () => true) {
      const lines = header.lines.filter(({ topic }) => wanted(topic));
      const topics = lines.map(({ topic, index }) => `${topic} ${index}`).join('\n');
      const same = (a: TimeView, b: TimeView) => a.min === b.min && a.max === b.max && a.width === b.width;
      if (lastView && same(lastView.view, view) && lastView.topics === topics) {
        if (lastView.version === version()) return lastView.lines;
      } else {
        want(
          lines.flatMap((line) => {
            const level = line.levels[levelFor(line, view)];
            const { from, to } = tilesIn(level, view.min, view.max);
            return level.tiles.slice(from, to);
          })
        );
      }
      lastView = { view: { ...view }, topics, version: version(), lines: lines.map((line) => show(line, view)) };
      return lastView.lines;
    },
    version: version.asReadonly(),
    loading: loading.asReadonly(),
    failed: failed.asReadonly(),
    settled: async () => {
      while (loading()) await load;
    },
    bytesHeld: () => Array.from(held.values()).reduce((sum, { byteLength }) => sum + byteLength, 0)
  };
}
