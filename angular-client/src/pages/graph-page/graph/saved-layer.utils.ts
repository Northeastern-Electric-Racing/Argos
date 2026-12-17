import type { Chart, Plugin } from 'chart.js';
import { SERIES_COLORS } from './graph-chart.utils';

/**
 * A saved graph's series: sample times (epoch ms, sorted) and their values, keyed like the live series it overlays
 * ("<topic> <index>"). Two flat buffers hold a 20-minute 100 Hz Run's 120k samples, rather than 120k objects.
 */
export type SavedSeries = { key: string; times: Float64Array; values: Float64Array };

/** An x range and the plot pixels it maps onto. */
type XView = { min: number; max: number; left: number; right: number };

type Extent = { min: number; max: number };

/** The first index whose time is at least `t` (or, with `after`, past it). */
function bound(times: Float64Array, t: number, after = false): number {
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] < t || (after && times[mid] === t)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The samples in [min, max], plus the one either side, so a line runs on to the plot's edges. */
export function visibleSlice(times: Float64Array, min: number, max: number): { start: number; end: number } {
  return { start: Math.max(0, bound(times, min) - 1), end: Math.min(times.length, bound(times, max, true) + 1) };
}

/** The value range of the samples in [min, max], which a y-axis fits as Chart.js fits one to live data. */
export function seriesExtent(times: Float64Array, values: Float64Array, min: number, max: number): Extent | undefined {
  const end = bound(times, max, true);
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = bound(times, min); i < end; i++) {
    lo = Math.min(lo, values[i]);
    hi = Math.max(hi, values[i]);
  }
  return lo <= hi ? { min: lo, max: hi } : undefined;
}

/**
 * The samples worth drawing from times[start..end), as [x pixel, value] pairs: in each pixel column the first,
 * lowest, highest and last samples, in time order (M4). Their polyline rasterizes like the full-resolution line,
 * from at most four vertices a column, so a full saved graph costs a few thousand lineTo calls a series.
 */
export function reduceToColumns(
  times: Float64Array,
  values: Float64Array,
  start: number,
  end: number,
  { min, max, left, right }: XView
): Float64Array {
  if (end <= start) return new Float64Array(0);
  const scale = (right - left) / (max - min);
  const columnOf = (i: number) => Math.floor((times[i] - min) * scale);
  const columns = columnOf(end - 1) - columnOf(start) + 1;
  const out = new Float64Array(2 * Math.min(end - start, 4 * columns));
  let n = 0;
  let emitted = -1;
  const emit = (i: number) => {
    if (i <= emitted) return;
    out[n++] = left + (times[i] - min) * scale;
    out[n++] = values[i];
    emitted = i;
  };
  for (let i = start; i < end; ) {
    const column = columnOf(i);
    let lo = i;
    let hi = i;
    let j = i + 1;
    for (; j < end && columnOf(j) === column; j++) {
      if (values[j] < values[lo]) lo = j;
      if (values[j] > values[hi]) hi = j;
    }
    emit(i);
    emit(Math.min(lo, hi));
    emit(Math.max(lo, hi));
    emit(j - 1);
    i = j;
  }
  return out.subarray(0, n);
}

/** Whether two views (see viewOf) are the same, so the layer drawn for one still fits the other. */
export function sameView(a: readonly unknown[] | undefined, b: readonly unknown[]): boolean {
  return a !== undefined && a.length === b.length && a.every((value, i) => value === b[i]);
}

/** A saved series as drawn: on the y-axis, and in the color, of the live series with its key. */
type SavedLine = { series: SavedSeries; axisId: string; color: string };

function linesOf(chart: Chart<'line'>, saved: readonly SavedSeries[]): SavedLine[] {
  const live = new Map(chart.data.datasets.map((dataset) => [dataset.label, dataset]));
  return saved.map((series, i) => {
    const dataset = live.get(series.key);
    const color = (dataset?.borderColor as string | undefined) ?? SERIES_COLORS[i % SERIES_COLORS.length];
    return { series, axisId: dataset?.yAxisID ?? 'y', color };
  });
}

/** What the layer is drawn from: the plot area, the canvas' size, and each line's scale range and color. */
function viewOf(chart: Chart<'line'>, lines: SavedLine[]): unknown[] {
  const { chartArea, canvas, currentDevicePixelRatio, scales } = chart;
  const view: unknown[] = [chartArea.left, chartArea.top, chartArea.right, chartArea.bottom];
  view.push(canvas.width, canvas.height, currentDevicePixelRatio, scales['x'].min, scales['x'].max);
  for (const { axisId, color } of lines) view.push(axisId, scales[axisId].min, scales[axisId].max, color);
  return view;
}

/**
 * The saved lines' look: thinner and fainter than the live lines (3 px), so live data reads on top. At a device pixel
 * ratio of 1, 1 px lines are hairlines to Skia, which rasterizes them about 4x faster than 2 px ones without a GPU (a
 * pan's frame in headless Chromium on SwiftShader: 19 ms against 78 ms); at 2 they are 2 device px wide.
 */
const SAVED_LINE = { width: 1, alpha: 0.6 };

/** Draws the saved lines onto `layer`, sized and scaled exactly like the live chart's canvas, clipped to its plot. */
function drawLayer(layer: HTMLCanvasElement, chart: Chart<'line'>, lines: SavedLine[]): void {
  const { canvas, chartArea: area, currentDevicePixelRatio: ratio } = chart;
  if (layer.width !== canvas.width || layer.height !== canvas.height) {
    layer.width = canvas.width;
    layer.height = canvas.height;
  }
  layer.style.width = canvas.style.width;
  layer.style.height = canvas.style.height;
  const ctx = layer.getContext('2d')!;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, layer.width, layer.height);
  // Chart.js works in CSS pixels on a canvas scaled by the device pixel ratio; scale the same way
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.save();
  ctx.beginPath();
  ctx.rect(area.left, area.top, area.right - area.left, area.bottom - area.top);
  ctx.clip();
  ctx.lineWidth = SAVED_LINE.width;
  ctx.globalAlpha = SAVED_LINE.alpha;
  const { x } = chart.scales;
  const view = { min: x.min, max: x.max, left: x.getPixelForValue(x.min), right: x.getPixelForValue(x.max) };
  for (const { series, axisId, color } of lines) {
    const y = chart.scales[axisId];
    const { start, end } = visibleSlice(series.times, x.min, x.max);
    const points = reduceToColumns(series.times, series.values, start, end, view);
    ctx.strokeStyle = color;
    ctx.beginPath();
    for (let i = 0; i < points.length; i += 2) {
      const py = y.getPixelForValue(points[i + 1]);
      if (i === 0) ctx.moveTo(points[i], py);
      else ctx.lineTo(points[i], py);
    }
    ctx.stroke();
  }
  ctx.restore();
}

/** The x window the live chart is being laid out for: its options' bounds, set per frame and by zoom and pan. */
function xBoundsOf(chart: Chart<'line'>): Extent {
  const x = chart.config.options?.scales?.['x'];
  return { min: typeof x?.min === 'number' ? x.min : -Infinity, max: typeof x?.max === 'number' ? x.max : Infinity };
}

/**
 * A saved graph drawn on its own canvas under the live chart's (transparent) one. A plugin on the live chart reads
 * its plot area and scales after every update and redraws the layer only when they changed (zoom, pan, resize, an
 * axis range), so a live frame that moves no scale leaves the layer alone. `fitY` fits the live y-axes to the saved
 * lines in view too, so the saved graph is never clipped and live points inside its range move no axis.
 */
export function createSavedLayer(source: {
  canvas: () => HTMLCanvasElement | undefined;
  series: () => readonly SavedSeries[];
  onDraw: (ms: number) => void;
}) {
  let drawnView: unknown[] | undefined;
  let extentBounds: Extent | undefined;
  const extents = new Map<string, Extent | undefined>();

  /** The saved lines' value range on an axis in the x window being laid out; recomputed only when that moves. */
  function axisExtent(chart: Chart<'line'>, axisId: string): Extent | undefined {
    const bounds = xBoundsOf(chart);
    if (bounds.min !== extentBounds?.min || bounds.max !== extentBounds.max) {
      extents.clear();
      extentBounds = bounds;
    }
    let min = Infinity;
    let max = -Infinity;
    for (const { series, axisId: id } of linesOf(chart, source.series())) {
      if (id !== axisId) continue;
      if (!extents.has(series.key)) {
        extents.set(series.key, seriesExtent(series.times, series.values, bounds.min, bounds.max));
      }
      const extent = extents.get(series.key);
      min = Math.min(min, extent?.min ?? Infinity);
      max = Math.max(max, extent?.max ?? -Infinity);
    }
    return min <= max ? { min, max } : undefined;
  }

  const plugin: Plugin<'line'> = {
    id: 'savedLayer',
    afterUpdate(chart) {
      const saved = source.series();
      const canvas = source.canvas();
      if (!saved.length || !canvas) return;
      const lines = linesOf(chart, saved);
      const view = viewOf(chart, lines);
      if (sameView(drawnView, view)) return;
      const start = performance.now();
      drawLayer(canvas, chart, lines);
      drawnView = view;
      source.onDraw(performance.now() - start);
    }
  };

  return {
    plugin,
    /** Forgets the drawn view and fitted ranges, so the next update redraws (the saved graph changed). */
    invalidate(): void {
      drawnView = undefined;
      extentBounds = undefined;
    },
    /**
     * Suggested bounds for a y scale that take in the saved lines on it, as data does: user limits still win, and
     * live points beyond them still widen the axis. Scriptable, so a zoom or pan, which updates the chart without a
     * graph frame, refits to the saved lines it brings into view. Chart.js 4.5.1 resolves every scale option but
     * callbacks as scriptable, though its types declare these as numbers.
     */
    fitY(axisId: string) {
      const fit = (side: keyof Extent) =>
        (({ chart }: { chart: Chart<'line'> }) => axisExtent(chart, axisId)?.[side]) as unknown;
      return { suggestedMin: fit('min') as number, suggestedMax: fit('max') as number };
    }
  };
}
