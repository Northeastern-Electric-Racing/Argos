import { GraphData } from 'src/utils/types.utils';

/** A line's points in time order: point i is at times[i] (epoch ms) with values[i]. */
export type Points = { times: Float64Array; values: Float64Array };

/** Points kept in one record on disk: 32 KB, under the 64 KB from which Chrome puts a value in a file of its own. */
export const CHUNK_POINTS = 2048;

/** Each level has a quarter of the points of the one below: the lowest and highest of every eight. */
export const LEVEL_FACTOR = 4;
const GROUP_POINTS = 2 * LEVEL_FACTOR;

/** A line's points as two flat arrays of 64-bit numbers, which hold every JavaScript number exactly. */
export function toPoints(line: readonly GraphData[]): Points {
  const sorted = line.every(({ x }, i) => i === 0 || x >= line[i - 1].x) ? line : [...line].sort((a, b) => a.x - b.x);
  return { times: Float64Array.from(sorted, ({ x }) => x), values: Float64Array.from(sorted, ({ y }) => y) };
}

/**
 * A coarser version of a line for drawing it zoomed out: of every eight points, the lowest and the highest at their own
 * times, so no spike is lost. The line's first and last points stay, so it starts and ends where it was saved.
 */
export function coarser({ times, values }: Points): Points {
  const kept: number[] = [];
  const keep = (i: number) => {
    if (i > (kept.at(-1) ?? -1)) kept.push(i);
  };
  if (times.length) keep(0);
  for (let start = 0; start < times.length; start += GROUP_POINTS) {
    const end = Math.min(start + GROUP_POINTS, times.length);
    let lo = -1;
    let hi = -1;
    for (let i = start; i < end; i++) {
      const value = values[i];
      if (Number.isNaN(value)) continue;
      if (lo < 0 || value < values[lo]) lo = i;
      if (hi < 0 || value > values[hi]) hi = i;
    }
    if (lo < 0) continue;
    keep(Math.min(lo, hi));
    keep(Math.max(lo, hi));
  }
  if (times.length) keep(times.length - 1);
  return { times: Float64Array.from(kept, (i) => times[i]), values: Float64Array.from(kept, (i) => values[i]) };
}

/** A line at every level of detail: its saved points first, then coarser ones, down to one that fits in one chunk. */
export function buildLevels(points: Points): Points[] {
  const levels = [points];
  while (levels.at(-1)!.times.length > CHUNK_POINTS) levels.push(coarser(levels.at(-1)!));
  return levels;
}

/** The first time in each chunk of a level, which says which chunks a time range needs without reading any. */
export function chunkStarts(times: Float64Array): Float64Array {
  return Float64Array.from({ length: Math.ceil(times.length / CHUNK_POINTS) }, (_, chunk) => times[chunk * CHUNK_POINTS]);
}
