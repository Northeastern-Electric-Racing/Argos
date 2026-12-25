import { Chart, type ChartConfiguration, type ChartDataset, type ChartOptions, type Plugin } from 'chart.js';
import { GraphData } from 'src/utils/types.utils';
import { badgeTimes, drawBadge, isTooBusyToDash, savedLineColor, savedLook, SavedLook } from './saved-look.utils';

/**
 * A saved graph's series: sample times (epoch ms, sorted) and their values, keyed like the live series it overlays
 * ("<topic> <index>"). Two flat buffers hold a 20-minute 100 Hz Run's 120k samples, rather than 120k objects.
 */
export type SavedSeries = { key: string; times: Float64Array; values: Float64Array };

/** A saved graph to draw under the live lines: its topics' series, just as saved, and the name its legend entry shows. */
export type SavedGraph = {
  id: string;
  name: string;
  series: readonly SavedSeries[];
  /** How much later (ms) than its saved times to draw it, such as at the time live plotting starts; 0 by default. */
  offsetMs?: number;
};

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
  const columnOf = (i: number) => Math.floor((times[i] - min) * scale);
  let emitted = -1;
  const emit = (i: number) => {
    if (i <= emitted) return;
    out.push({ x: times[i], y: values[i] });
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
  return out;
}

/** The value a line through the samples has at time `t`; undefined before the first sample and after the last. */
export function valueAt(times: Float64Array, values: Float64Array, t: number): number | undefined {
  const i = bound(times, t);
  if (times[i] === t) return values[i];
  if (i === 0 || i === times.length) return undefined;
  const along = (t - times[i - 1]) / (times[i] - times[i - 1]);
  return values[i - 1] + along * (values[i] - values[i - 1]);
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

/**
 * A saved series as drawn: in its saved graph's look, and on the y-axis and in the color (the live line's own; its line
 * is drawn dimmer) of the live series with its key.
 */
type SavedLine = { graphId: string; series: SavedSeries; offsetMs: number; look: SavedLook; axisId: string; color: string };

/** The lines to draw: those of every saved graph that isn't hidden, less the topics hidden from the live legend. */
function linesOf(chart: Chart<'line'>, graphs: readonly SavedGraph[], hidden: ReadonlySet<string>): SavedLine[] {
  const live = new Map(chart.data.datasets.map((dataset, index) => [dataset.label, { dataset, index }]));
  return graphs.flatMap(({ id, series, offsetMs = 0 }, slot) => {
    if (hidden.has(id)) return [];
    const look = savedLook(slot);
    return series.flatMap((s) => {
      const topic = live.get(s.key);
      if (!topic || !chart.isDatasetVisible(topic.index)) return [];
      const { yAxisID = 'y', borderColor } = topic.dataset;
      return [{ graphId: id, series: s, offsetMs, look, axisId: yAxisID, color: borderColor as string }];
    });
  });
}

/** What the saved chart is held to: the live chart's size, plot area, and each saved line's scale range and color. */
function viewOf(chart: Chart<'line'>, lines: SavedLine[]): unknown[] {
  const { chartArea, width, height, currentDevicePixelRatio, scales } = chart;
  const view: unknown[] = [chartArea.left, chartArea.top, chartArea.right, chartArea.bottom];
  view.push(width, height, currentDevicePixelRatio, scales['x'].min, scales['x'].max);
  for (const { series, axisId, color } of lines) view.push(series, axisId, scales[axisId].min, scales[axisId].max, color);
  return view;
}

/**
 * The saved lines' widths: thinner than the live lines (3 px), and dimmer (see savedLineColor), so live data reads on
 * top. A busy line is a hairline, which Skia rasterizes far faster than wider ones without a GPU; a line calm enough to
 * dash has little to rasterize, and its dashes read better a little wider.
 */
const SAVED_LINE_WIDTH = { busy: 1, dashed: 1.5 };

/** How visible the other saved graphs stay while one is brought forward from the legend. */
const FADED_ALPHA = 0.2;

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
      elements: { point: { radius: 0, hoverRadius: 0 }, line: { tension: 0 } }
    },
    plugins: [plugin]
  };
}

/** How long the saved chart's last redraw took: in all, and in Chart.js's update and draw alone (not thinning). */
export type SavedChartDraw = { totalMs: number; chartMs: number };

/**
 * The saved graphs drawn by a second Chart.js chart, on its own canvas under the live chart's (transparent) one. A
 * plugin on the live chart reads its size, plot area and scales after every update and, only when they changed
 * (zoom, pan, resize, an axis range), holds the saved chart to them: the live plot area as layout padding around
 * hidden axes, the live x and y ranges as exact scale bounds, and the saved lines thinned to the plot's width. A live
 * frame that moves no scale leaves the saved chart alone. `fitY` fits the live y-axes to the saved lines in view too,
 * so the saved graphs are never clipped and live points inside their range move no axis.
 *
 * Each saved graph has its own look (see savedLook): its lines' dash, and lettered badges repeated along them.
 *
 * After each redraw an alignment guard checks that the two charts really line up (see keepInLine). Out of line, the
 * saved chart is hidden at once and rebuilt once; still out, it stays hidden for good and `onMisaligned` tells the
 * page, rather than ever showing saved lines at the wrong times or values.
 */
export function createSavedChart(source: {
  canvas: () => HTMLCanvasElement | undefined;
  graphs: () => readonly SavedGraph[];
  /** The ids of the saved graphs not to draw. */
  hidden: () => ReadonlySet<string>;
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
  /** The lines the saved chart draws, in its datasets' order. */
  let drawn: SavedLine[] = [];
  /** The saved graph brought forward from the legend, if any (see spotlight). */
  let spotlit: string | undefined;
  /** Bumped by each draw of the saved chart, to tell whether a resize drew it. */
  let draws = 0;
  /** Nothing fades while the saved graph brought forward is itself hidden. */
  const alphaOf = ({ graphId }: SavedLine) =>
    graphId === spotlit || drawn.every((line) => line.graphId !== spotlit) ? 1 : FADED_ALPHA;
  const looks: Plugin<'line'> = {
    id: 'savedLooks',
    beforeDatasetDraw(chart, { index }) {
      chart.ctx.globalAlpha = alphaOf(drawn[index]);
    },
    afterDatasetsDraw(chart) {
      for (const line of drawn) {
        chart.ctx.globalAlpha = alphaOf(line);
        drawBadges(chart, line);
      }
      chart.ctx.globalAlpha = 1;
    },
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
    saved = new Chart(canvas, savedChartConfig(looks));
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
    const width = area.right - area.left;
    drawn = lines;
    target.data.datasets = lines.map(({ series, offsetMs, look, axisId, color }) => {
      const y = scales[axisId];
      targetScales[axisId] ??= hiddenScale('y', y.min, y.max);
      let dataset = datasets.get(series);
      if (!dataset) {
        dataset = { label: series.key, data: [] };
        datasets.set(series, dataset);
      }
      // Thinned at its saved times; only the points handed to Chart.js are moved to where they're drawn
      const view = { min: x.min - offsetMs, max: x.max - offsetMs, width };
      const { start, end } = visibleSlice(series.times, view.min, view.max);
      const points = thinToColumns(series.times, series.values, start, end, view);
      if (offsetMs) for (const point of points) point.x += offsetMs;
      const pxPer = { x: width / (x.max - x.min), y: (area.bottom - area.top) / (y.max - y.min) };
      dataset.data = points;
      dataset.yAxisID = axisId;
      dataset.borderColor = savedLineColor(color);
      const busy = isTooBusyToDash(points, pxPer);
      dataset.borderDash = busy ? [] : look.dash;
      dataset.borderWidth = busy ? SAVED_LINE_WIDTH.busy : SAVED_LINE_WIDTH.dashed;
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
    for (const { series, offsetMs, axisId: id } of linesOf(chart, source.graphs(), source.hidden())) {
      if (id !== axisId) continue;
      if (!extents.has(series)) {
        extents.set(series, seriesExtent(series.times, series.values, bounds.min - offsetMs, bounds.max - offsetMs));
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
      const graphs = source.graphs();
      const canvas = source.canvas();
      if (gaveUp || !graphs.length || !canvas) {
        destroy();
        return;
      }
      const fresh = saved?.canvas !== canvas;
      const target = saved?.canvas === canvas ? saved : create(canvas);
      const lines = linesOf(chart, graphs, source.hidden());
      const view = viewOf(chart, lines);
      if (sameView(drawnView, view)) return;
      // The canvases' boxes on the page only change when the saved chart is new or resized
      const placed = fresh || target.width !== chart.width || target.height !== chart.height;
      const start = performance.now();
      const chartStart = mirror(chart, target, lines);
      const end = performance.now();
      if (!keepInLine(chart, target, lines, placed)) return;
      drawnView = view;
      source.onDraw({ totalMs: end - start, chartMs: end - chartStart });
    },
    afterDestroy: destroy
  };

  return {
    plugin,
    /** Forgets the drawn view and what was kept of each saved line, so the next update redraws (the saved graphs changed). */
    invalidate(): void {
      drawnView = undefined;
      extentBounds = undefined;
      datasets.clear();
    },
    /** Brings a saved graph forward by fading the others, or none of them: repaints what is drawn, thinning nothing. */
    spotlight(id: string | undefined): void {
      if (id === spotlit) return;
      spotlit = id;
      saved?.draw();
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

/**
 * Draws a line's badges on it at its saved graph's times (see badgeTimes), or one halfway along if it has none in view.
 * Like a contour line's label, a badge sits on the line where it is drawn, between samples as well as on them.
 */
function drawBadges(chart: Chart, { series: { times, values }, offsetMs, look, axisId, color }: SavedLine): void {
  const { ctx, chartArea: area, scales } = chart;
  const { x } = scales;
  const from = Math.max(x.min, times[0] + offsetMs);
  const to = Math.min(x.max, times[times.length - 1] + offsetMs);
  const at = badgeTimes({ min: x.min, max: x.max, width: area.right - area.left }, look.slot);
  const inView = at.filter((t) => t >= from && t <= to);
  for (const t of inView.length || !(from <= to) ? inView : [(from + to) / 2]) {
    const y = scales[axisId].getPixelForValue(valueAt(times, values, t - offsetMs) ?? NaN);
    if (y >= area.top && y <= area.bottom) drawBadge(ctx, look, color, x.getPixelForValue(t), y);
  }
}

/** The x window the live chart is being laid out for: its options' bounds, set per frame and by zoom and pan. */
function xBoundsOf(chart: Chart<'line'>): Extent {
  const x = chart.config.options?.scales?.['x'];
  return { min: typeof x?.min === 'number' ? x.min : -Infinity, max: typeof x?.max === 'number' ? x.max : Infinity };
}
