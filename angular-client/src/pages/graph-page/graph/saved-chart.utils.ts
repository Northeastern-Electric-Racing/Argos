import { Chart, type ChartConfiguration, type ChartDataset, type ChartOptions, type Plugin } from 'chart.js';
import type { Signal } from '@angular/core';
import { timeIndex } from 'src/utils/array.utils';
import { thin } from 'src/utils/thin.utils';
import { GraphData } from 'src/utils/types.utils';
import { SERIES_COLORS } from './graph-chart.utils';

/**
 * A saved graph's series: sample times (epoch ms, sorted) and their values, keyed like the live series it overlays
 * ("<topic> <index>"). Two flat buffers hold a 20-minute 100 Hz Run's 120k samples, rather than 120k objects.
 */
export type SavedSeries = {
  key: string;
  times: Float64Array;
  values: Float64Array;
  /** Tells the same topic's lines in several saved graphs apart; the key alone does for one graph. */
  id?: string;
  /** The line's color, instead of its live series' one. */
  color?: string;
  /** Draws the line this much later than its times, to line Runs up; the times themselves never change. */
  shiftMs?: number;
  /** With samples already thinned out of `times`: how many were saved in the view. */
  savedInView?: number;
};

/** The time shown (epoch ms) and the pixels it is shown across. */
export type TimeView = { min: number; max: number; width: number };

/** A saved graph that loads as the view needs it. */
export type SavedLayer = {
  /** The live series its lines go with, one per line. */
  keys: readonly string[];
  /** What it has for a view now. Starts loading what the view still needs. */
  series(view: TimeView): readonly SavedSeries[];
  /** Goes up as more has loaded. */
  version: Signal<number>;
};

type Extent = { min: number; max: number };

/** The samples in [min, max], plus the one either side, so a line runs on to the plot's edges. */
export function visibleSlice(times: Float64Array, min: number, max: number): { start: number; end: number } {
  return { start: Math.max(0, timeIndex(times, min) - 1), end: Math.min(times.length, timeIndex(times, max, true) + 1) };
}

/** The value range of the samples in [min, max], which a y-axis fits as Chart.js fits one to live data. */
export function seriesExtent(times: Float64Array, values: Float64Array, min: number, max: number): Extent | undefined {
  const end = timeIndex(times, max, true);
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = timeIndex(times, min); i < end; i++) {
    if (values[i] < lo) lo = values[i];
    if (values[i] > hi) hi = values[i];
  }
  return lo <= hi ? { min: lo, max: hi } : undefined;
}

/**
 * The samples worth drawing from times[start..end), as Chart.js points at their own times: in each pixel column of a
 * plot `width` px wide showing [min, max], the first, lowest, highest and last samples, in time order (M4). Their
 * line rasterizes like the full-resolution one, so the saved chart gets a few thousand points a series, not 120k.
 */
export function thinToColumns(
  times: Float64Array,
  values: Float64Array,
  start: number,
  end: number,
  { min, max, width }: { min: number; max: number; width: number }
): GraphData[] {
  const out: GraphData[] = [];
  const scale = width / (max - min);
  const bucketOf = (time: number) => Math.floor((time - min) * scale);
  thin(times, values, { start, end, bucketOf }, (i) => out.push({ x: times[i], y: values[i] }));
  return out;
}

/** The most samples a pixel column is drawn from: as many as thinning would leave it, so up to here none is left out. */
const SAMPLES_PER_COLUMN = 4;
/**
 * The most pixel columns drawn over all the lines together. Past about 30 lines across a full-width plot, too many to
 * tell a pixel apart in, each line gets fewer and wider columns, so more graphs hardly slow a zoom or take memory.
 */
const MAX_COLUMNS = 40_000;
const columnsEach = (width: number, lines: number) => Math.min(width, Math.floor(MAX_COLUMNS / Math.max(1, lines)));
/** Lines with at least this much room between samples (CSS px) show each one as a dot. */
const DOT_SPACING_PX = 6;
const DOT_RADIUS = 2;

/** A saved series' line for a view: every sample in it while its columns can hold them, else thinned to the columns. */
function lineFor(
  series: SavedSeries,
  view: TimeView,
  columns: number
): { points: GraphData[]; drawn: number; saved: number; dots: boolean } {
  const { times, values, shiftMs = 0, savedInView } = series;
  // The window moves to the line's own times, so its samples are read as saved and only drawn later
  const own = { min: view.min - shiftMs, max: view.max - shiftMs, width: columns };
  const { start, end } = visibleSlice(times, own.min, own.max);
  const sparse = end - start <= SAMPLES_PER_COLUMN * columns;
  const points = sparse
    ? Array.from({ length: end - start }, (_, i) => ({ x: times[start + i], y: values[start + i] }))
    : thinToColumns(times, values, start, end, own);
  if (shiftMs) for (const point of points) point.x += shiftMs;
  const inView = timeIndex(times, own.max, true) - timeIndex(times, own.min);
  const whole = savedInView === undefined || savedInView <= inView;
  return {
    points,
    drawn: Math.min(points.length, inView),
    saved: whole ? inView : savedInView,
    dots: whole && sparse && end - start <= view.width / DOT_SPACING_PX
  };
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

/** A saved series as drawn: on the y-axis of the live series with its key, and in its color unless it has its own. */
type SavedLine = { series: SavedSeries; axisId: string; color: string };

/** The saved lines to draw: a series hidden from the legend takes its saved lines with it. */
function linesOf(chart: Chart<'line'>, saved: readonly SavedSeries[]): SavedLine[] {
  const { datasets } = chart.data;
  const live = new Map(datasets.map((dataset) => [dataset.label, dataset]));
  const hidden = new Set(datasets.filter((_, i) => !chart.isDatasetVisible(i)).map(({ label }) => label));
  return saved
    .filter(({ key }) => !hidden.has(key))
    .map((series, i) => {
      const dataset = live.get(series.key);
      const liveColor = dataset?.borderColor as string | undefined;
      const color = series.color
        ? series.color + SAVED_LINE.ownColorAlpha
        : (liveColor ?? SERIES_COLORS[i % SERIES_COLORS.length]) + SAVED_LINE.alpha;
      return { series, axisId: dataset?.yAxisID ?? 'y', color };
    });
}

/** Tells a saved line apart from every other: its key, or its id where several graphs share the key. */
const idOf = ({ id, key }: SavedSeries) => id ?? key;

/**
 * What the saved chart is held to: the live chart's size, plot area, and each saved line's scale range, color, samples
 * and shift.
 */
function viewOf(chart: Chart<'line'>, lines: SavedLine[]): unknown[] {
  const { chartArea, width, height, currentDevicePixelRatio, scales } = chart;
  const view: unknown[] = [chartArea.left, chartArea.top, chartArea.right, chartArea.bottom];
  view.push(width, height, currentDevicePixelRatio, scales['x'].min, scales['x'].max);
  for (const { axisId, color, series } of lines) {
    view.push(axisId, scales[axisId].min, scales[axisId].max, color, series.times, series.shiftMs);
  }
  return view;
}

/**
 * The saved lines' look: thinner and fainter than the live lines (3 px), so live data reads on top; as #1091's layer,
 * 1 px (a hairline, which Skia rasterizes far faster than wider lines without a GPU) at 60% opacity. A line in its own
 * color is told apart from others by it, not only from its live line, so it is stronger, at 85%.
 */
const SAVED_LINE = { width: 1, alpha: '99', ownColorAlpha: 'd9' };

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
 * How long the saved chart's last redraw took, in all and in Chart.js's update and draw alone (not thinning), and how
 * many of the samples saved in the view it drew.
 */
export type SavedChartDraw = { totalMs: number; chartMs: number; drawn: number; saved: number };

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
  /** How many lines `series` gives, known before asking for them. */
  lineCount: () => number;
  /** The saved lines, as loaded for a view. */
  series: (view: TimeView) => readonly SavedSeries[];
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
  const extents = new Map<string, { times: Float64Array; extent: Extent | undefined }>();
  /** Reused across redraws, so Chart.js keeps each line's state and elements rather than rebuilding them. */
  const datasets = new Map<string, ChartDataset<'line', GraphData[]>>();
  /** Bumped by each draw of the saved chart, to tell whether a resize drew it. */
  let draws = 0;
  /** Of the samples saved in the last view drawn, how many were drawn. */
  let coverage = { drawn: 0, saved: 0 };
  const countDraws: Plugin<'line'> = {
    id: 'savedChartDraws',
    afterDraw: () => {
      draws++;
    }
  };

  /**
   * The saved lines for the live chart's x range. Before the layout the plot's width isn't known, so they are asked for
   * at the canvas's, which gets the same detail or a little finer; the axes' fit and the drawing so share one view.
   */
  const seriesIn = (chart: Chart<'line'>, { min, max }: Extent) =>
    source.series({ min, max, width: columnsEach(chart.width, source.lineCount()) });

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
    const columns = columnsEach(view.width, lines.length);
    coverage = { drawn: 0, saved: 0 };
    const closed = new Set(datasets.keys());
    target.data.datasets = lines.map(({ series, axisId, color }) => {
      targetScales[axisId] ??= hiddenScale('y', scales[axisId].min, scales[axisId].max);
      const { points, drawn, saved: inView, dots } = lineFor(series, view, columns);
      coverage.drawn += drawn;
      coverage.saved += inView;
      // Chart.js 4.5.1 keeps a dataset's first point options through every update('none'), so a line needs a new dataset
      // to gain or lose its dots, or change their color
      const id = dots ? `${idOf(series)} dots ${color}` : idOf(series);
      closed.delete(id);
      let dataset = datasets.get(id);
      if (!dataset) {
        const pointRadius = dots ? DOT_RADIUS : 0;
        dataset = { label: idOf(series), data: [], pointRadius, pointBackgroundColor: color, pointBorderWidth: 0 };
        datasets.set(id, dataset);
      }
      dataset.data = points;
      dataset.yAxisID = axisId;
      dataset.borderColor = color;
      return dataset;
    });
    for (const id of closed) datasets.delete(id);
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
    if (draws === before) target.update('none');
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
    for (const { series, axisId: id } of linesOf(chart, seriesIn(chart, bounds))) {
      if (id !== axisId) continue;
      const { times, values, shiftMs = 0 } = series;
      let fitted = extents.get(idOf(series));
      if (fitted?.times !== times) {
        fitted = { times, extent: seriesExtent(times, values, bounds.min - shiftMs, bounds.max - shiftMs) };
        extents.set(idOf(series), fitted);
      }
      const { extent } = fitted;
      min = Math.min(min, extent?.min ?? Infinity);
      max = Math.max(max, extent?.max ?? -Infinity);
    }
    return min <= max ? { min, max } : undefined;
  }

  const plugin: Plugin<'line'> = {
    id: 'savedChart',
    afterUpdate(chart) {
      const series = seriesIn(chart, chart.scales['x']);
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
      source.onDraw({ totalMs: end - start, chartMs: end - chartStart, ...coverage });
    },
    afterDestroy: destroy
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

/** The x window the live chart is being laid out for: its options' bounds, set per frame and by zoom and pan. */
function xBoundsOf(chart: Chart<'line'>): Extent {
  const x = chart.config.options?.scales?.['x'];
  return { min: typeof x?.min === 'number' ? x.min : -Infinity, max: typeof x?.max === 'number' ? x.max : Infinity };
}
