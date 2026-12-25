import { Chart, type ChartConfiguration, type ChartDataset, type ChartOptions, type Plugin } from 'chart.js';
import { GraphData } from 'src/utils/types.utils';
import { SERIES_COLORS } from './graph-chart.utils';

/**
 * A saved graph's series: sample times (epoch ms, sorted) and their values, keyed like the live series it overlays
 * ("<topic> <index>"). Two flat buffers hold a 20-minute 100 Hz Run's 120k samples, rather than 120k objects.
 */
export type SavedSeries = { key: string; times: Float64Array; values: Float64Array };

export type Extent = { min: number; max: number };

/** What a plot shows of a line: the times from `min` to `max`, across `width` pixels. */
export type SavedView = { min: number; max: number; width: number };

/**
 * A saved line as the saved chart draws it, wherever its points are held: every one in the browser (inMemoryLine), or
 * only what is on screen (saved-overlay.ts). Its points keep the times they were saved with; `shiftMs` later on the
 * live time axis is where they are drawn, which is how Runs from different days line up.
 */
export type SavedLine = {
  /** Its own among the lines drawn; two saved graphs can each have a line with the same key. */
  id: string;
  /** Keyed like the live series it overlays, whose y-axis it shares. */
  key: string;
  shiftMs: number;
  /** By default, the color of the live series with its key. */
  color?: string;
  /** Whether that live series takes this line's color, so a topic has one color wherever it is drawn. */
  colorsLive?: boolean;
  /** The points to draw for a view, in its own times. */
  points(view: SavedView): GraphData[];
  /** Its value range from `min` to `max`, in its own times. */
  extent(min: number, max: number): Extent | undefined;
};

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
  { min, max, width }: SavedView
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

/** A line drawn from a whole series held in the browser, thinned here on every redraw. */
export function inMemoryLine({ key, times, values }: SavedSeries, placed: Partial<SavedLine> = {}): SavedLine {
  return {
    id: key,
    key,
    shiftMs: 0,
    points: (view) => {
      const { start, end } = visibleSlice(times, view.min, view.max);
      return thinToColumns(times, values, start, end, view);
    },
    extent: (min, max) => seriesExtent(times, values, min, max),
    ...placed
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

/** The saved chart's x-axis for lines drawn `shiftMs` later: the live one's range, less the shift. */
const xAxisIdFor = (shiftMs: number) => (shiftMs === 0 ? 'x' : `x${shiftMs}`);

/**
 * Where the saved chart is out of line with the live one, from numbers Chart.js already holds (no DOM layout read):
 * the plot area's four sides, and, on each of the saved chart's axes, the pixel each chart puts the live axis's min
 * and max at. About ten numbers; empty when every one is within ALIGNMENT_TOLERANCE_PX. `shifts` are the saved chart's
 * x-axes for lines drawn later than their own times, each by its shift, which are held to the live x-axis.
 */
export function measureAlignment(
  live: AlignedChart,
  saved: AlignedChart,
  shifts: ReadonlyMap<string, number> = new Map()
): Mismatch[] {
  const mismatches = SIDES.flatMap((side) => compare(`chartArea.${side}`, live.chartArea[side], saved.chartArea[side]));
  for (const [id, savedScale] of Object.entries(saved.scales)) {
    const shiftMs = shifts.get(id);
    const liveScale = live.scales[shiftMs === undefined ? id : 'x'];
    if (!liveScale) {
      mismatches.push({ measure: `scale ${id} (missing from the live chart)`, live: NaN, saved: NaN });
      continue;
    }
    for (const end of ['min', 'max'] as const) {
      const value = liveScale[end];
      const savedPixel = savedScale.getPixelForValue(value - (shiftMs ?? 0));
      mismatches.push(...compare(`${id}.getPixelForValue(${end})`, liveScale.getPixelForValue(value), savedPixel));
    }
  }
  return mismatches;
}

/** Where the saved canvas sits out of line with the live one on the page: their boxes' left, top, width and height. */
export function measurePlacement(live: Box, saved: Box): Mismatch[] {
  return (['left', 'top', 'width', 'height'] as const).flatMap((side) => compare(`canvas.${side}`, live[side], saved[side]));
}

/** A saved line as drawn: on the y-axis of the live series with its key, in its own color or that series'. */
type DrawnLine = { line: SavedLine; axisId: string; color: string };

/** What the saved chart is held to: the live chart's size, plot area, and each saved line's scale range and color. */
function viewOf(chart: Chart<'line'>, lines: DrawnLine[]): unknown[] {
  const { chartArea, width, height, currentDevicePixelRatio, scales } = chart;
  const view: unknown[] = [chartArea.left, chartArea.top, chartArea.right, chartArea.bottom];
  view.push(width, height, currentDevicePixelRatio, scales['x'].min, scales['x'].max);
  for (const { line, axisId, color } of lines) {
    view.push(line.id, line.shiftMs, axisId, scales[axisId].min, scales[axisId].max, color);
  }
  return view;
}

/**
 * The saved lines' look: thinner and fainter than the live lines (3 px), so live data reads on top; as #1091's layer,
 * 1 px (a hairline, which Skia rasterizes far faster than wider lines without a GPU) at 60% opacity.
 */
const SAVED_LINE = { width: 1, alpha: '99' };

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

/** How long the saved chart's last redraw took: in all, and in Chart.js's update and draw alone (not thinning). */
export type SavedChartDraw = { totalMs: number; chartMs: number };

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
  lines: () => readonly SavedLine[];
  /** The live chart's y-axis for a series key. */
  axisOf: (key: string) => string;
  onDraw: (draw: SavedChartDraw) => void;
  /** Called after each redraw with what the plot now shows, on the live time axis. */
  onView: (view: SavedView) => void;
  onMisaligned: (mismatches: Mismatch[]) => void;
}) {
  let saved: Chart<'line', GraphData[]> | undefined;
  /** At most one rebuild for the graph's lifetime, so a lasting fault can't make it retry forever. */
  let rebuilt = false;
  /** Set when the saved chart was still out of line after its rebuild: it isn't drawn again in this graph. */
  let gaveUp = false;
  let drawnView: unknown[] | undefined;
  let extentBounds: Extent | undefined;
  const extents = new Map<string, Extent | undefined>();
  /** Reused across redraws, so Chart.js keeps each line's state and elements rather than rebuilding them. */
  const datasets = new Map<string, ChartDataset<'line', GraphData[]>>();
  /** Bumped by each draw of the saved chart, to tell whether a resize drew it. */
  let draws = 0;

  function drawnLines(chart: Chart<'line'>): DrawnLine[] {
    const live = new Map(chart.data.datasets.map((dataset) => [dataset.label, dataset]));
    return source.lines().map((line, i) => {
      const liveColor = live.get(line.key)?.borderColor as string | undefined;
      const color = line.color ?? liveColor ?? SERIES_COLORS[i % SERIES_COLORS.length];
      return { line, axisId: source.axisOf(line.key), color };
    });
  }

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
  function mirror(chart: Chart<'line'>, target: Chart<'line', GraphData[]>, lines: DrawnLine[]): number {
    const { chartArea: area, scales } = chart;
    const { x } = scales;
    const options = target.config.options!;
    // With no axis, legend or title shown, the plot area is the canvas less this padding: the live plot area exactly.
    // autoPadding would widen any side under half a line's width.
    options.layout = {
      autoPadding: false,
      padding: { left: area.left, top: area.top, right: chart.width - area.right, bottom: chart.height - area.bottom }
    };
    const targetScales: Record<string, ReturnType<typeof hiddenScale>> = {};
    target.data.datasets = lines.map(({ line, axisId, color }) => {
      const view = { min: x.min - line.shiftMs, max: x.max - line.shiftMs, width: area.right - area.left };
      const xAxisID = xAxisIdFor(line.shiftMs);
      targetScales[xAxisID] ??= hiddenScale('x', view.min, view.max);
      targetScales[axisId] ??= hiddenScale('y', scales[axisId].min, scales[axisId].max);
      let dataset = datasets.get(line.id);
      if (!dataset) {
        dataset = { label: line.key, data: [] };
        datasets.set(line.id, dataset);
      }
      dataset.data = line.points(view);
      dataset.xAxisID = xAxisID;
      dataset.yAxisID = axisId;
      dataset.borderColor = color + SAVED_LINE.alpha;
      return dataset;
    });
    options.scales = targetScales as NonNullable<typeof options.scales>;
    // Lines no longer drawn would keep their points
    const drawn = new Set(lines.map(({ line }) => line.id));
    for (const id of datasets.keys()) if (!drawn.has(id)) datasets.delete(id);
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
  function misalignment(
    chart: Chart<'line'>,
    target: Chart<'line', GraphData[]>,
    lines: DrawnLine[],
    placed: boolean
  ): Mismatch[] {
    const shifts = new Map(lines.map(({ line: { shiftMs } }) => [xAxisIdFor(shiftMs), shiftMs]));
    const mismatches = measureAlignment(chart, target, shifts);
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
  function keepInLine(chart: Chart<'line'>, target: Chart<'line', GraphData[]>, lines: DrawnLine[], placed: boolean) {
    let mismatches = misalignment(chart, target, lines, placed);
    if (mismatches.length === 0) return true;
    const { canvas } = target;
    canvas.style.visibility = 'hidden';
    console.error('Saved graph is out of line with the live graph:', mismatches);
    if (!rebuilt) {
      rebuilt = true;
      const rebuiltChart = create(canvas);
      mirror(chart, rebuiltChart, lines);
      mismatches = misalignment(chart, rebuiltChart, lines, true);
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
    for (const line of source.lines()) {
      if (source.axisOf(line.key) !== axisId) continue;
      if (!extents.has(line.id)) {
        extents.set(line.id, line.extent(bounds.min - line.shiftMs, bounds.max - line.shiftMs));
      }
      const extent = extents.get(line.id);
      min = Math.min(min, extent?.min ?? Infinity);
      max = Math.max(max, extent?.max ?? -Infinity);
    }
    return min <= max ? { min, max } : undefined;
  }

  const plugin: Plugin<'line'> = {
    id: 'savedChart',
    afterUpdate(chart) {
      const canvas = source.canvas();
      if (gaveUp || !source.lines().length || !canvas) {
        destroy();
        return;
      }
      const fresh = saved?.canvas !== canvas;
      const target = saved?.canvas === canvas ? saved : create(canvas);
      const lines = drawnLines(chart);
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
      const { min, max } = chart.scales['x'];
      source.onView({ min, max, width: chart.chartArea.right - chart.chartArea.left });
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
