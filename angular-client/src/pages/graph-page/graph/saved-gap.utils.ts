import type { Chart, Plugin } from 'chart.js';
import Theme from 'src/services/theme.service';
import { GraphData } from 'src/utils/types.utils';
import {
  type Cursor,
  cursorOf,
  HOVER_REACH_PERIODS,
  sampleAtPixel,
  SeriesDataset,
  TOOLTIP_OFFSET,
  typicalPeriod
} from './graph-chart.utils';
import { bound, linesOf, SavedSeries } from './saved-chart.utils';

/** A saved line's value at a time, and the samples it is read from: the same one twice when a sample is right there. */
export type SavedReading = { value: number; before: GraphData; after: GraphData };

/**
 * What a saved line reads at time `t`: its sample there, or the point on the straight line between the samples either
 * side. Null before the first sample, after the last, and in a gap, where the line is drawn but nothing was measured:
 * an interval over twice HOVER_REACH_PERIODS of the topic's typical period, the gaps the live hover leaves out too
 * (see hoverSample). Read from the saved samples themselves, not the thinned ones drawn.
 */
export function readSavedLine({ times, values }: SavedSeries, t: number): SavedReading | null {
  const i = bound(times, t);
  if (i === times.length) return null;
  const after = { x: times[i], y: values[i] };
  if (after.x === t) return { value: after.y, before: after, after };
  if (i === 0) return null;
  const before = { x: times[i - 1], y: values[i - 1] };
  const interval = after.x - before.x;
  if (interval > 2 * HOVER_REACH_PERIODS * typicalPeriod((j) => times[j], times.length, i)) return null;
  return { value: before.y + ((after.y - before.y) * (t - before.x)) / interval, before, after };
}

/** As many decimals as the graph's tooltip shows. */
export const MAX_DECIMALS = 4;

const roundTo = (value: number, decimals: number) => +value.toFixed(decimals);

function decimalsOf(value: number): number {
  return String(roundTo(value, MAX_DECIMALS)).split('.')[1]?.length ?? 0;
}

/** Live against saved at one moment, rounded as shown. */
export type Comparison = {
  /** The moment both are read at (epoch ms). */
  time: number;
  live: number | null;
  saved: number | null;
  /** live - saved, null without both. */
  gap: number | null;
  /**
   * The live value is between the two saved samples the saved one is read from, so the gap is smaller than the saved
   * line's own step there, and either sign could be right.
   */
  unsure: boolean;
  decimals: number;
  reading: SavedReading | null;
};

/**
 * Compares a hovered live sample with the saved line at the live sample's own time, so only the saved side is ever read
 * between samples. Without a live sample there, the saved line is read at the pointer's time. Null without either.
 */
export function compareAt(
  series: SavedSeries | undefined,
  pointerTime: number,
  sample: GraphData | null
): Comparison | null {
  const time = sample?.x ?? pointerTime;
  const reading = series ? readSavedLine(series, time) : null;
  if (!sample && !reading) return null;
  const measured = [sample?.y, reading?.before.y, reading?.after.y].filter((value) => value !== undefined);
  // Between samples a line has endless decimals; show no more than were measured
  const decimals = Math.max(...measured.map(decimalsOf));
  const live = sample && roundTo(sample.y, decimals);
  const saved = reading && roundTo(reading.value, decimals);
  const both = live !== null && saved !== null && reading !== null;
  const [low, high] = both ? [reading.before.y, reading.after.y].sort((a, b) => a - b) : [0, 0];
  return {
    time,
    live,
    saved,
    // From the rounded values, so the row adds up
    gap: both ? roundTo(live - saved, decimals) : null,
    unsure: both && low < high && live >= low && live <= high,
    decimals,
    reading
  };
}

/** One topic's comparison under the pointer, and where its points are on the canvas (px). */
export type GapRow = Comparison & {
  key: string;
  color: string;
  /** Its live line is hidden from the legend, rather than without data here. */
  liveHidden: boolean;
  /** The saved graph has the topic, though maybe not at this time. */
  inSaved: boolean;
  x: number;
  liveY: number | null;
  savedY: number | null;
};

type Size = { width: number; height: number };

/** Everything under the pointer: a row per topic with live or saved data there, in the legend's order. */
export type GapReading = {
  cursor: Cursor;
  rows: GapRow[];
  /** The chart's size (px), which the table stays inside. */
  box: Size;
  /** How long the x-axis is, which decides how precise times are, as on its ticks. */
  spanMs: number;
};

/** Reads every topic drawn at the pointer, or null while nothing is hovered or there is no data there. */
export function readGaps(chart: Chart<'line'>, savedGraph: readonly SavedSeries[]): GapReading | null {
  const cursor = cursorOf(chart);
  const { x } = chart.scales;
  const pointerTime = cursor && x.getValueForPixel(cursor.x);
  if (!cursor || typeof pointerTime !== 'number') return null;
  const savedLines = new Map(linesOf(chart, savedGraph).map((line) => [line.series.key, line]));

  const rowOf = (key: string, color: string, axisId: string, datasetIndex?: number): GapRow[] => {
    const shown = datasetIndex !== undefined && chart.isDatasetVisible(datasetIndex);
    const sample = shown ? sampleAtPixel(chart, datasetIndex, cursor.x) : null;
    const comparison = compareAt(savedLines.get(key)?.series, pointerTime, sample?.value ?? null);
    if (!comparison) return [];
    const { time, reading } = comparison;
    return [
      {
        ...comparison,
        key,
        color,
        liveHidden: datasetIndex !== undefined && !shown,
        inSaved: savedLines.has(key),
        x: x.getPixelForValue(time),
        liveY: sample?.y ?? null,
        savedY: reading && chart.scales[axisId].getPixelForValue(reading.value)
      }
    ];
  };

  const datasets = chart.data.datasets as SeriesDataset[];
  const live = datasets.flatMap(({ label = '', borderColor, yAxisID = 'y' }, index) =>
    rowOf(label, borderColor as string, yAxisID, index)
  );
  const liveKeys = new Set(datasets.map(({ label }) => label));
  const savedOnly = [...savedLines.values()]
    .filter(({ series }) => !liveKeys.has(series.key))
    .flatMap(({ series, color, axisId }) => rowOf(series.key, color, axisId));
  const rows = [...live, ...savedOnly];
  if (rows.length === 0) return null;
  return { cursor, rows, box: { width: chart.width, height: chart.height }, spanMs: x.max - x.min };
}

/** How far, in pixels, a row's points, or anywhere in the gap between them, are above or below `y`. */
function distanceFrom({ liveY, savedY }: GapRow, y: number): number {
  const ys = [liveY, savedY].filter((value) => value !== null);
  return Math.max(0, Math.min(...ys) - y, y - Math.max(...ys));
}

/** The row nearest the pointer (the first on a tie), and the `limit` nearest ones, kept in their own order. */
export function nearestRows(rows: GapRow[], y: number, limit: number): { focus: GapRow; shown: GapRow[] } {
  const nearest = [...rows].sort((a, b) => distanceFrom(a, y) - distanceFrom(b, y));
  const near = new Set(nearest.slice(0, limit));
  return { focus: nearest[0], shown: rows.filter((row) => near.has(row)) };
}

/**
 * Where the readout goes in the chart's box: below-right of the pointer, on its left where it would cross the right
 * edge, and slid up from the bottom one. Where neither side has room (phones), above or below the pointer instead, on
 * the side with more.
 */
export function placeReadout({ x, y }: Cursor, { width, height }: Size, box: Size): { x: number; y: number } {
  const right = x + TOOLTIP_OFFSET;
  const left = x - TOOLTIP_OFFSET - width;
  const beside = right + width <= box.width ? right : left >= 0 ? left : null;
  if (beside !== null) return { x: beside, y: Math.max(0, Math.min(y + TOOLTIP_OFFSET, box.height - height)) };
  return {
    x: Math.max(0, Math.min(x - width / 2, box.width - width)),
    y: y < box.height / 2 ? Math.min(y + TOOLTIP_OFFSET, box.height - height) : Math.max(0, y - TOOLTIP_OFFSET - height)
  };
}

/** The saved point's open ring, a little larger than the live one's filled dot, which can sit inside it. */
const RING_RADIUS = 5.5;
/** How far the line between the two points stays off them. */
const GAP_LINE_CLEARANCE = 7;
/** The gap being read, the color of its number in the table. */
const FOCUS_COLOR = '#fff'; // white

/** Marks each saved reading with an open ring, joined to its live dot by a line as long as the gap. */
function drawGaps(chart: Chart<'line'>, { rows, cursor }: GapReading): void {
  const { ctx } = chart;
  const { focus } = nearestRows(rows, cursor.y, 1);
  /** Edged in the page background, so a mark stays visible on its own thick or dense line. */
  const strokeEdged = (path: Path2D, color: string, width: number) => {
    ctx.strokeStyle = Theme.page;
    ctx.lineWidth = width + 2;
    ctx.stroke(path);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke(path);
  };
  ctx.save();
  for (const row of rows) {
    const { color, x, liveY, savedY } = row;
    if (savedY === null) continue;
    if (liveY !== null && Math.abs(liveY - savedY) > 2 * GAP_LINE_CLEARANCE) {
      const clearance = Math.sign(savedY - liveY) * GAP_LINE_CLEARANCE;
      const line = new Path2D();
      line.moveTo(x, liveY + clearance);
      line.lineTo(x, savedY - clearance);
      strokeEdged(line, row === focus ? FOCUS_COLOR : color, row === focus ? 3 : 2);
    }
    const ring = new Path2D();
    ring.arc(x, savedY, RING_RADIUS, 0, 2 * Math.PI);
    strokeEdged(ring, color, 2);
  }
  ctx.restore();
}

/**
 * Reads live, saved and the gap at the pointer each time the live chart draws, so they follow both the pointer and
 * arriving data, marks them on the lines, and hands them to the page for its table (null when there is nothing to show).
 */
export function createSavedGap(source: {
  series: () => readonly SavedSeries[];
  onRead: (reading: GapReading | null) => void;
}): Plugin<'line'> {
  return {
    id: 'savedGap',
    afterDatasetsDraw(chart) {
      const series = source.series();
      const reading = series.length ? readGaps(chart, series) : null;
      if (reading) drawGaps(chart, reading);
      source.onRead(reading);
    }
  };
}
