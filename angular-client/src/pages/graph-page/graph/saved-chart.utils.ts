import { Chart, type ChartConfiguration, type ChartDataset, type ChartOptions, type Plugin } from 'chart.js';
import { GraphData } from 'src/utils/types.utils';
import { TimeColumn, timeAt, ValueColumn, valueAt } from 'src/pages/graph-page/saved-graphs/packed-columns.utils';
import { SERIES_COLORS } from './graph-chart.utils';

/**
 * A saved graph's series: its points' times and values, keyed like the live series it overlays ("<topic> <index>").
 * Packed columns hold a 20-minute 100 Hz Run's 120k points in 6 to 9 bytes each, rather than as 120k objects.
 */
export type SavedSeries = {
  key: string;
  times: TimeColumn;
  values: ValueColumn;
  /** Drawn in this color, to tell several saved graphs apart, rather than its topic's. */
  color?: string;
};

type Extent = { min: number; max: number };

/** The first index whose time is at least `t` (or, with `after`, past it). */
function bound({ base, raw }: TimeColumn, t: number, after = false): number {
  const offset = t - base;
  let lo = 0;
  let hi = raw.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (raw[mid] < offset || (after && raw[mid] === offset)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The samples in [min, max], plus the one either side, so a line runs on to the plot's edges. */
export function visibleSlice(times: TimeColumn, min: number, max: number): { start: number; end: number } {
  return { start: Math.max(0, bound(times, min) - 1), end: Math.min(times.raw.length, bound(times, max, true) + 1) };
}

/** The value range of the samples in [min, max], which a y-axis fits as Chart.js fits one to live data. */
export function seriesExtent(times: TimeColumn, values: ValueColumn, min: number, max: number): Extent | undefined {
  const start = bound(times, min);
  const end = bound(times, max, true);
  if (start >= end) return undefined;
  const { raw } = values;
  let lo = start;
  let hi = start;
  let lowest = raw[start];
  let highest = lowest;
  for (let i = start + 1; i < end; i++) {
    const value = raw[i];
    if (value < lowest) {
      lowest = value;
      lo = i;
    } else if (value > highest) {
      highest = value;
      hi = i;
    }
  }
  return { min: valueAt(values, lo), max: valueAt(values, hi) };
}

/**
 * The samples worth drawing from start up to end, as Chart.js points at their own times: in each pixel column of a
 * plot `width` px wide showing [min, max], the first, lowest, highest and last samples, in time order (M4). Their
 * line rasterizes like the full-resolution one, so the saved chart gets a few thousand points a series, not 120k.
 * Only those are read out of their packed columns; the rest are compared as they are stored.
 */
export function thinToColumns(
  times: TimeColumn,
  values: ValueColumn,
  start: number,
  end: number,
  { min, max, width }: { min: number; max: number; width: number }
): GraphData[] {
  const out: GraphData[] = [];
  const offsets = times.raw;
  const { raw } = values;
  const from = min - times.base;
  const columnWidth = (max - min) / width;
  let emitted = -1;
  const emit = (i: number) => {
    if (i <= emitted) return;
    out.push({ x: timeAt(times, i), y: valueAt(values, i) });
    emitted = i;
  };
  for (let i = start; i < end; ) {
    const nextColumn = from + (Math.floor((offsets[i] - from) / columnWidth) + 1) * columnWidth;
    let lo = i;
    let hi = i;
    let lowest = raw[i];
    let highest = lowest;
    let j = i + 1;
    // Each number is read once: the columns' types differ from line to line, which makes reading them the slow part
    for (; j < end && offsets[j] < nextColumn; j++) {
      const value = raw[j];
      if (value < lowest) {
        lowest = value;
        lo = j;
      } else if (value > highest) {
        highest = value;
        hi = j;
      }
    }
    emit(i);
    emit(Math.min(lo, hi));
    emit(Math.max(lo, hi));
    emit(j - 1);
    i = j;
  }
  return out;
}

/** Whether two views (see viewOf) are the same, so the saved chart drawn for one still fits the other. */
export function sameView(a: readonly unknown[] | undefined, b: readonly unknown[]): boolean {
  return a !== undefined && a.length === b.length && a.every((value, i) => value === b[i]);
}

/** How far apart (CSS px) the saved and live charts may draw the same thing before it counts as out of line. */
export const ALIGNMENT_TOLERANCE_PX = 0.5;

/** One number the two charts disagree on: what was measured, and its value in each. */
export type Mismatch = { measure: string; live: number; saved: number };

/** What alignment is read from, as a Chart.js chart has it (a plain object in tests). */
export type AlignedChart = {
  chartArea: { left: number; top: number; right: number; bottom: number };
  scales: Record<string, { min: number; max: number; getPixelForValue(value: number): number }>;
};

/** A canvas's box on the page, as getBoundingClientRect() gives it. */
export type Box = { left: number; top: number; width: number; height: number };

/** No mismatch when the two values are within ALIGNMENT_TOLERANCE_PX. Written so that NaN (a broken scale) fails. */
function compare(measure: string, live: number, saved: number): Mismatch[] {
  return Math.abs(saved - live) <= ALIGNMENT_TOLERANCE_PX ? [] : [{ measure, live, saved }];
}

const SIDES = ['left', 'top', 'right', 'bottom'] as const;

/**
 * Where the saved chart is out of line with the live one, from numbers Chart.js already holds (no DOM layout read):
 * the plot area's four sides, and, on each of the saved chart's axes, the pixel each chart puts the live axis's min
 * and max at. About ten numbers; empty when every one is within ALIGNMENT_TOLERANCE_PX.
 */
export function measureAlignment(live: AlignedChart, saved: AlignedChart): Mismatch[] {
  const mismatches = SIDES.flatMap((side) => compare(`chartArea.${side}`, live.chartArea[side], saved.chartArea[side]));
  for (const [id, savedScale] of Object.entries(saved.scales)) {
    const liveScale = live.scales[id];
    if (!liveScale) {
      mismatches.push({ measure: `scale ${id} (missing from the live chart)`, live: NaN, saved: NaN });
      continue;
    }
    for (const end of ['min', 'max'] as const) {
      const value = liveScale[end];
      const measure = `${id}.getPixelForValue(${end})`;
      mismatches.push(...compare(measure, liveScale.getPixelForValue(value), savedScale.getPixelForValue(value)));
    }
  }
  return mismatches;
}

/** Where the saved canvas sits out of line with the live one on the page: their boxes' left, top, width and height. */
export function measurePlacement(live: Box, saved: Box): Mismatch[] {
  return (['left', 'top', 'width', 'height'] as const).flatMap((side) => compare(`canvas.${side}`, live[side], saved[side]));
}

/** A saved series as drawn: on the y-axis of the live series with its key, and in its color unless given another. */
type SavedLine = { series: SavedSeries; axisId: string; color: string };

function linesOf(chart: Chart<'line'>, saved: readonly SavedSeries[]): SavedLine[] {
  const live = new Map(chart.data.datasets.map((dataset) => [dataset.label, dataset]));
  const keys = [...new Set(saved.map(({ key }) => key))];
  return saved.map((series) => {
    const dataset = live.get(series.key);
    const topicColor = SERIES_COLORS[keys.indexOf(series.key) % SERIES_COLORS.length];
    const color = series.color ?? (dataset?.borderColor as string | undefined) ?? topicColor;
    return { series, axisId: dataset?.yAxisID ?? 'y', color };
  });
}

/** What the saved chart is held to: the live chart's size, plot area, and each saved line's scale range and color. */
function viewOf(chart: Chart<'line'>, lines: SavedLine[]): unknown[] {
  const { chartArea, width, height, currentDevicePixelRatio, scales } = chart;
  const view: unknown[] = [chartArea.left, chartArea.top, chartArea.right, chartArea.bottom];
  view.push(width, height, currentDevicePixelRatio, scales['x'].min, scales['x'].max);
  for (const { axisId, color } of lines) view.push(axisId, scales[axisId].min, scales[axisId].max, color);
  return view;
}

/**
 * The saved lines' look: thinner and fainter than the live lines (3 px), so live data reads on top; as #1091's layer,
 * 1 px (a hairline, which Skia rasterizes far faster than wider lines without a GPU) at 60% opacity. A line given its
 * own color is at full strength, as that color sets it apart from the live ones.
 */
const SAVED_LINE = { width: 1, alpha: '99' };

/** Saved points this far apart (px), or more, are each marked with a dot, `radius` px, so the points themselves show. */
const SAVED_POINT = { spacing: 5, radius: 2 };

/** A scale that only maps values to pixels: no ticks, grid or room in the layout, and exactly [min, max]. */
const hiddenScale = (axis: 'x' | 'y', min: number, max: number) => ({
  type: 'linear' as const,
  axis,
  display: false,
  bounds: 'data' as const,
  min,
  max
});

type PluginOptions = NonNullable<ChartOptions<'line'>['plugins']>;

/**
 * The saved chart's configuration: a line chart that draws only its lines. It takes no events, so the live chart
 * on top keeps every gesture, and runs none of the globally registered plugins (legend, tooltip, zoom, decimation),
 * keeping only its own. Not responsive: it is sized from the live chart, in the same update (see mirror).
 */
function savedChartConfig(plugin: Plugin<'line'>): ChartConfiguration<'line', GraphData[]> {
  // false turns a registered plugin off for one chart (Chart.js 4.5.1), though the types only take its options
  const pluginsOff = { legend: false, tooltip: false, decimation: false, zoom: false } as unknown as PluginOptions;
  return {
    type: 'line',
    data: { datasets: [] },
    options: {
      responsive: false,
      maintainAspectRatio: false,
      animation: false,
      parsing: false,
      normalized: true,
      spanGaps: true,
      events: [],
      plugins: pluginsOff,
      elements: { point: { radius: 0, hoverRadius: 0 }, line: { borderWidth: SAVED_LINE.width, tension: 0 } }
    },
    plugins: [plugin]
  };
}

/**
 * How long the saved chart's last redraw took: in all, and in Chart.js's update and draw alone (not thinning). And the
 * color it drew each line in, by the line's key.
 */
export type SavedChartDraw = { totalMs: number; chartMs: number; colors: ReadonlyMap<string, string> };

/**
 * A saved graph drawn by a second Chart.js chart, on its own canvas under the live chart's (transparent) one. A
 * plugin on the live chart reads its size, plot area and scales after every update and, only when they changed
 * (zoom, pan, resize, an axis range), holds the saved chart to them: the live plot area as layout padding around
 * hidden axes, the live x and y ranges as exact scale bounds, and the saved lines thinned to the plot's width. A live
 * frame that moves no scale leaves the saved chart alone. `fitY` fits the live y-axes to the saved lines in view too,
 * so the saved graph is never clipped and live points inside its range move no axis.
 *
 * After each redraw an alignment guard checks that the two charts really line up (see keepInLine). Out of line, the
 * saved chart is hidden at once and rebuilt once; still out, it stays hidden for good and `onMisaligned` tells the
 * page, rather than ever showing saved lines at the wrong times or values.
 */
export function createSavedChart(source: {
  canvas: () => HTMLCanvasElement | undefined;
  series: () => readonly SavedSeries[];
  onDraw: (draw: SavedChartDraw) => void;
  onMisaligned: (mismatches: Mismatch[]) => void;
}) {
  let saved: Chart<'line', GraphData[]> | undefined;
  /** At most one rebuild for the graph's lifetime, so a lasting fault can't make it retry forever. */
  let rebuilt = false;
  /** Set when the saved chart was still out of line after its rebuild: it isn't drawn again in this graph. */
  let gaveUp = false;
  let drawnView: unknown[] | undefined;
  let extentBounds: Extent | undefined;
  const extents = new Map<SavedSeries, Extent | undefined>();
  /** Reused across redraws, so Chart.js keeps each line's state and elements rather than rebuilding them. */
  const datasets = new Map<SavedSeries, ChartDataset<'line', GraphData[]>>();
  /** Bumped by each draw of the saved chart, to tell whether a resize drew it. */
  let draws = 0;
  const countDraws: Plugin<'line'> = {
    id: 'savedChartDraws',
    afterDraw: () => {
      draws++;
    }
  };

  function destroy(): void {
    saved?.destroy();
    saved = undefined;
    drawnView = undefined;
    datasets.clear();
  }

  /** A new saved chart on `canvas`, in place of any on another (the template made a new one). */
  function create(canvas: HTMLCanvasElement): Chart<'line', GraphData[]> {
    destroy();
    saved = new Chart(canvas, savedChartConfig(countDraws));
    return saved;
  }

  /**
   * Holds the saved chart to the live chart's size, plot area and ranges, and redraws it. Returns when Chart.js's own
   * part (update and draw, after thinning) began.
   */
  function mirror(chart: Chart<'line'>, target: Chart<'line', GraphData[]>, lines: SavedLine[]): number {
    const { chartArea: area, scales } = chart;
    const { x } = scales;
    const options = target.config.options!;
    // With no axis, legend or title shown, the plot area is the canvas less this padding: the live plot area exactly.
    // autoPadding would widen any side under half a line's width.
    options.layout = {
      autoPadding: false,
      padding: { left: area.left, top: area.top, right: chart.width - area.right, bottom: chart.height - area.bottom }
    };
    const targetScales: Record<string, ReturnType<typeof hiddenScale>> = { x: hiddenScale('x', x.min, x.max) };
    const view = { min: x.min, max: x.max, width: area.right - area.left };
    target.data.datasets = lines.map(({ series, axisId, color }) => {
      targetScales[axisId] ??= hiddenScale('y', scales[axisId].min, scales[axisId].max);
      let dataset = datasets.get(series);
      if (!dataset) {
        dataset = { label: series.key, data: [] };
        datasets.set(series, dataset);
      }
      const { start, end } = visibleSlice(series.times, x.min, x.max);
      dataset.data = thinToColumns(series.times, series.values, start, end, view);
      dataset.pointRadius = (end - start) * SAVED_POINT.spacing <= view.width ? SAVED_POINT.radius : 0;
      dataset.yAxisID = axisId;
      dataset.borderColor = series.color ? color : color + SAVED_LINE.alpha;
      dataset.pointBackgroundColor = color;
      dataset.pointBorderWidth = 0;
      return dataset;
    });
    options.scales = targetScales as NonNullable<typeof options.scales>;
    const resized =
      target.width !== chart.width ||
      target.height !== chart.height ||
      target.currentDevicePixelRatio !== chart.currentDevicePixelRatio;
    const chartStart = performance.now();
    const before = draws;
    // A resize updates and draws the chart itself, reading the device pixel ratio from the window as the live chart
    // does; it skips both when the canvas' pixels stay the same size
    if (resized) target.resize(chart.width, chart.height);
    // Not update('none'), which keeps the dots' first radius (Chart.js 4.5.1); animation is off for the whole chart
    if (draws === before) target.update();
    return chartStart;
  }

  /**
   * Where the saved chart just drawn is out of line with the live one: always its plot area and scales (cheap); with
   * `placed`, also the canvases' boxes, which forces a layout, so only for a new or resized saved chart.
   */
  function misalignment(chart: Chart<'line'>, target: Chart<'line', GraphData[]>, placed: boolean): Mismatch[] {
    const mismatches = measureAlignment(chart, target);
    if (placed) {
      mismatches.push(...measurePlacement(chart.canvas.getBoundingClientRect(), target.canvas.getBoundingClientRect()));
    }
    return mismatches;
  }

  /**
   * The alignment guard, run after every redraw. In line: true. Out of line: hides the saved canvas at once (this runs
   * inside the live chart's update, before the browser paints), logs the mismatches, and destroys and rebuilds the
   * saved chart, once in the graph's lifetime. A rebuilt chart in line is shown again (true); otherwise the saved
   * chart stays hidden and destroyed, and the page is told (false).
   */
  function keepInLine(chart: Chart<'line'>, target: Chart<'line', GraphData[]>, lines: SavedLine[], placed: boolean) {
    let mismatches = misalignment(chart, target, placed);
    if (mismatches.length === 0) return true;
    const { canvas } = target;
    canvas.style.visibility = 'hidden';
    console.error('Saved graph is out of line with the live graph:', mismatches);
    if (!rebuilt) {
      rebuilt = true;
      const rebuiltChart = create(canvas);
      mirror(chart, rebuiltChart, lines);
      mismatches = misalignment(chart, rebuiltChart, true);
      if (mismatches.length === 0) {
        canvas.style.visibility = '';
        return true;
      }
      console.error('Saved graph is still out of line after a rebuild; hiding it:', mismatches);
    }
    gaveUp = true;
    destroy();
    source.onMisaligned(mismatches);
    return false;
  }

  /** The saved lines' value range on an axis in the x window being laid out; recomputed only when that moves. */
  function axisExtent(chart: Chart<'line'>, axisId: string): Extent | undefined {
    // A saved graph that isn't shown doesn't stretch the live axes
    if (gaveUp) return undefined;
    const bounds = xBoundsOf(chart);
    if (bounds.min !== extentBounds?.min || bounds.max !== extentBounds.max) {
      extents.clear();
      extentBounds = bounds;
    }
    let min = Infinity;
    let max = -Infinity;
    for (const { series, axisId: id } of linesOf(chart, source.series())) {
      if (id !== axisId) continue;
      if (!extents.has(series)) {
        extents.set(series, seriesExtent(series.times, series.values, bounds.min, bounds.max));
      }
      const extent = extents.get(series);
      min = Math.min(min, extent?.min ?? Infinity);
      max = Math.max(max, extent?.max ?? -Infinity);
    }
    return min <= max ? { min, max } : undefined;
  }

  const plugin: Plugin<'line'> = {
    id: 'savedChart',
    afterUpdate(chart) {
      const series = source.series();
      const canvas = source.canvas();
      if (gaveUp || !series.length || !canvas) {
        destroy();
        return;
      }
      const fresh = saved?.canvas !== canvas;
      const target = saved?.canvas === canvas ? saved : create(canvas);
      const lines = linesOf(chart, series);
      const view = viewOf(chart, lines);
      if (sameView(drawnView, view)) return;
      // The canvases' boxes on the page only change when the saved chart is new or resized
      const placed = fresh || target.width !== chart.width || target.height !== chart.height;
      const start = performance.now();
      const chartStart = mirror(chart, target, lines);
      const end = performance.now();
      if (!keepInLine(chart, target, lines, placed)) return;
      drawnView = view;
      const colors = new Map(lines.map(({ series: { key }, color }) => [key, color]));
      source.onDraw({ totalMs: end - start, chartMs: end - chartStart, colors });
    },
    afterDestroy: destroy
  };

  return {
    plugin,
    /** Forgets the drawn view and fitted ranges, so the next update redraws (the saved graph changed). */
    invalidate(): void {
      drawnView = undefined;
      extentBounds = undefined;
      const open = new Set(source.series());
      for (const series of datasets.keys()) if (!open.has(series)) datasets.delete(series);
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

/** The x window the live chart is being laid out for: its options' bounds, set per frame and by zoom and pan. */
function xBoundsOf(chart: Chart<'line'>): Extent {
  const x = chart.config.options?.scales?.['x'];
  return { min: typeof x?.min === 'number' ? x.min : -Infinity, max: typeof x?.max === 'number' ? x.max : Infinity };
}
