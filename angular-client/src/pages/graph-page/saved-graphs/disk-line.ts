import { GraphData } from 'src/utils/types.utils';
import { bound, Extent, SavedLineSource, SavedLineView, seriesExtent, visibleSlice } from '../graph/saved-chart.utils';
import { ChunkReader, ChunkRef } from './chunk-reader';
import { LEVEL_FACTOR, Points } from './graph-levels.utils';
import { StoredLine } from './saved-graph-db';
import { lineKey } from './saved-graph.utils';

/** Points to read for each pixel across: enough for each pixel column's lowest and highest. */
const POINTS_PER_PX = 2;

/** Part of a view's line, and whether it is from the level wanted or the outline standing in for one not read yet. */
type Piece = Points & { complete: boolean };

const slice = ({ times, values }: Points, start: number, end: number): Points => ({
  times: times.subarray(start, end),
  values: values.subarray(start, end)
});

/** The lowest and highest points in each pixel column, in time order, skipping values that aren't numbers. */
function extremesPerColumn(pieces: readonly Points[], { min, max, width }: SavedLineView, offsetMs: number): GraphData[] {
  const points: GraphData[] = [];
  const scale = width / (max - min);
  for (const { times, values } of pieces) {
    for (let i = 0; i < times.length; ) {
      const column = Math.floor((times[i] - min) * scale);
      let lo = i;
      let hi = i;
      let next = i + 1;
      for (; next < times.length && Math.floor((times[next] - min) * scale) === column; next++) {
        // Written so that a NaN, never less nor more, gives way to the first number
        if (!(values[next] >= values[lo])) lo = Number.isNaN(values[next]) ? lo : next;
        if (!(values[next] <= values[hi])) hi = Number.isNaN(values[next]) ? hi : next;
      }
      const [first, last] = [Math.min(lo, hi), Math.max(lo, hi)];
      points.push({ x: times[first] + offsetMs, y: values[first] });
      if (last !== first) points.push({ x: times[last] + offsetMs, y: values[last] });
      i = next;
    }
  }
  return points;
}

/**
 * A line of a graph kept on disk, for the saved chart. A view is drawn from the coarsest level that still has two
 * points a pixel, and only that level's chunks in view are read; far enough in, that is the saved points themselves,
 * every one of them. Chunks not in memory yet are drawn from the outline (the coarsest level, always held) until they
 * are read. `offsetMs` draws the line that much later than it was recorded, to line Runs up; what is saved is untouched.
 */
export function diskLine({
  graphId,
  line,
  stored,
  outline,
  chunk,
  offsetMs = 0,
  look
}: {
  graphId: number;
  line: number;
  stored: StoredLine;
  outline: Points;
  chunk: ChunkReader['chunk'];
  offsetMs?: number;
  look?: SavedLineSource['look'];
}): SavedLineSource {
  const outlineLevel = stored.levels.length - 1;

  /** The coarsest level with enough points between two times: each has LEVEL_FACTOR times fewer than the one below. */
  function levelFor({ min, max }: Extent, canvasWidth: number): number {
    const { start, end } = visibleSlice(outline.times, min, max);
    let level = outlineLevel;
    for (let count = end - start; level > 0 && count < POINTS_PER_PX * canvasWidth; count *= LEVEL_FACTOR) level--;
    return level;
  }

  /** The line between two (saved) times and the point either side, in order, chunk by chunk. */
  function piecesOf({ min, max }: Extent, level: number): Piece[] {
    if (level === outlineLevel) return [{ ...outline, complete: true }];
    const starts = stored.levels[level];
    // From the chunk holding the point before the view, to the one holding the point after it
    const first = Math.max(0, bound(starts, min) - 1);
    const last = Math.max(first, bound(starts, max, true) - 1);
    const pieces: Piece[] = [];
    for (let c = first; c < starts.length && (c <= last || pieces.at(-1)!.times.at(-1)! <= max); c++) {
      const ref: ChunkRef = { graphId, line, level, chunk: c };
      const held = chunk(ref);
      const standIn = () => slice(outline, bound(outline.times, starts[c]), bound(outline.times, starts[c + 1] ?? Infinity));
      pieces.push({ ...(held ?? standIn()), complete: held !== undefined });
      if (c >= last && !held) break;
    }
    return pieces;
  }

  const savedTimes = ({ min, max }: Extent): Extent => ({ min: min - offsetMs, max: max - offsetMs });

  return {
    id: `${graphId}/${line}`,
    key: lineKey(stored),
    look,

    points(view) {
      const range = savedTimes(view);
      const level = levelFor(range, view.canvasWidth);
      const pieces = piecesOf(range, level);
      const inView = pieces.map((piece) => {
        const { start, end } = visibleSlice(piece.times, range.min, range.max);
        return slice(piece, start, end);
      });
      const complete = pieces.every((piece) => piece.complete);
      const count = inView.reduce((sum, { times }) => sum + times.length, 0);
      // Few enough to draw all of them: nothing between the saved points and the screen
      const points =
        level === 0 && complete && count <= POINTS_PER_PX * view.canvasWidth
          ? inView.flatMap(({ times, values }) => Array.from(times, (t, i) => ({ x: t + offsetMs, y: values[i] })))
          : extremesPerColumn(inView, { ...view, ...range }, offsetMs);
      return { points, complete };
    },

    extent({ canvasWidth, ...view }) {
      const range = savedTimes(view);
      return piecesOf(range, levelFor(range, canvasWidth))
        .map(({ times, values }) => seriesExtent(times, values, range.min, range.max))
        .reduce(
          (all, part) =>
            all && part ? { min: Math.min(all.min, part.min), max: Math.max(all.max, part.max) } : all ?? part,
          undefined
        );
    }
  };
}
