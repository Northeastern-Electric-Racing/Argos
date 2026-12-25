import { Extent, seriesExtent, visibleSlice } from 'src/pages/graph-page/graph/saved-chart.utils';
import { GraphData } from 'src/utils/types.utils';

/** Points in time order, 16 bytes each. */
export type Points = { times: Float64Array; values: Float64Array };

/** One line's answer to a view: the points to draw, and how many are saved in its window (as many, if none were left out). */
export type SeenLine = Points & { saved: number };

/** Marks a column of numbers scylla-server sent as they are, 8 bytes each. */
const RAW = 255;

/**
 * Reads scylla-server's answer to a view, a line at a time in the order asked for: the count saved in the window and
 * the answer's length in bytes (u32s, little endian), then the points as saved_points.rs packs them.
 */
export function readView(body: ArrayBuffer): SeenLine[] {
  const view = new DataView(body);
  const lines: SeenLine[] = [];
  for (let at = 0; at < body.byteLength; ) {
    const saved = view.getUint32(at, true);
    const end = at + 8 + view.getUint32(at + 4, true);
    const count = view.getUint32(at + 8, true);
    const times = new Float64Array(count);
    const values = new Float64Array(count);
    readColumn(view, readColumn(view, at + 12, times), values);
    lines.push({ saved, times, values });
    at = end;
  }
  return lines;
}

/**
 * Fills `out` from the packed column at `at`, and returns where it ends. Most are whole numbers over a power of ten, in
 * zigzag LEB128 differences; dividing by an exact power of ten gives the very f64 that the decimal parses to.
 */
function readColumn(view: DataView, at: number, out: Float64Array): number {
  const decimals = view.getUint8(at++);
  if (decimals === RAW) {
    for (let i = 0; i < out.length; i++, at += 8) out[i] = view.getFloat64(at, true);
    return at;
  }
  // Parsed, as 10 ** 18 needn't be exact
  const power = Number(`1e${decimals}`);
  let scaled = 0;
  for (let i = 0; i < out.length; i++) {
    let zigzag = 0;
    // Multiplied rather than shifted: differences can pass 32 bits, but never f64's 53
    for (let place = 1, byte = 128; byte >= 128; place *= 128) {
      byte = view.getUint8(at++);
      zigzag += (byte & 127) * place;
    }
    scaled += zigzag % 2 === 0 ? zigzag / 2 : -(zigzag + 1) / 2;
    out[i] = scaled / power;
  }
  return at;
}

/** A stretch of a line as the browser holds it: everything there is to draw from `from` to `to`. */
export type Stretch = SeenLine & {
  from: number;
  to: number;
  /** How much time each pixel column it was thinned to covers. */
  columnMs: number;
};

/** The view asked of a line, in its own times. */
export type LineView = { min: number; max: number; columnMs: number };

/** Whether a stretch has every saved point from `from` to `to`, so zooming into it needs nothing more. */
export const isWhole = ({ saved, times }: SeenLine): boolean => saved === times.length;

/** Whether a stretch has all a plot can show of a view: it reaches both ends, as finely as the plot's columns. */
export function covers(stretch: Stretch | undefined, view: LineView): boolean {
  return (
    !!stretch &&
    stretch.from <= view.min &&
    stretch.to >= view.max &&
    (isWhole(stretch) || stretch.columnMs <= view.columnMs)
  );
}

/** A run of held points: those of `points` from index `start` up to `end`. */
type Slice = { points: Points; start: number; end: number };

/**
 * What to draw of a line for a view: the detailed stretch where there is one, and the overview of the whole line past
 * its ends, so a view that has just moved shows something everywhere until its own detail arrives.
 */
export function heldSlices(
  overview: Stretch | undefined,
  detail: Stretch | undefined,
  { min, max, columnMs }: LineView
): Slice[] {
  const slice = (points: Points, from: number, to: number): Slice => ({ points, ...visibleSlice(points.times, from, to) });
  const overlaps = detail && detail.times.length > 0 && detail.from < max && detail.to > min;
  if (!detail || !overlaps || covers(overview, { min, max, columnMs })) return overview ? [slice(overview, min, max)] : [];
  const middle = slice(detail, min, max);
  if (!overview || (detail.from <= min && detail.to >= max)) return [middle];
  const first = detail.times[0];
  const last = detail.times[detail.times.length - 1];
  const before = slice(overview, min, Math.min(first, max));
  const after = slice(overview, Math.max(last, min), max);
  while (before.end > before.start && overview.times[before.end - 1] >= first) before.end--;
  while (after.start < after.end && overview.times[after.start] <= last) after.start++;
  return [before, middle, after].filter(({ start, end }) => end > start);
}

/** Held points as Chart.js points. */
export function toGraphData(slices: Slice[]): GraphData[] {
  const out: GraphData[] = [];
  for (const { points, start, end } of slices) {
    for (let i = start; i < end; i++) out.push({ x: points.times[i], y: points.values[i] });
  }
  return out;
}

/** The value range of held points from `min` to `max`. */
export function extentOf(slices: Slice[], min: number, max: number): Extent | undefined {
  const extents = slices
    .map(({ points, start, end }) =>
      seriesExtent(points.times.subarray(start, end), points.values.subarray(start, end), min, max)
    )
    .filter((extent) => extent !== undefined);
  if (extents.length === 0) return undefined;
  return { min: Math.min(...extents.map((e) => e.min)), max: Math.max(...extents.map((e) => e.max)) };
}

/** The held point nearest `time`: always one that was saved, at its own time. */
export function nearestPoint(slices: Slice[], time: number): GraphData | undefined {
  let nearest: GraphData | undefined;
  for (const { x, y } of toGraphData(slices)) {
    if (!nearest || Math.abs(x - time) < Math.abs(nearest.x - time)) nearest = { x, y };
  }
  return nearest;
}
