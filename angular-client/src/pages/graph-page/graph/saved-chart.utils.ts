import { Chart, type ChartConfiguration, type ChartDataset, type ChartOptions, type Plugin } from 'chart.js';
import { GraphData } from 'src/utils/types.utils';
import { SERIES_COLORS } from './graph-chart.utils';

/**
 * A saved graph's series: sample times (epoch ms, sorted) and their values, keyed like the live series it overlays
 * ("<topic> <index>"). Two flat buffers hold a 20-minute 100 Hz Run's 120k samples, rather than 120k objects.
 */
export type SavedSeries = { key: string; times: Float64Array; values: Float64Array };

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

/** Whether two views (see viewOf) are the same, so the saved chart drawn for one still fits the other. */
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
 */
export function createSavedChart(source: {
  canvas: () => HTMLCanvasElement | undefined;
  series: () => readonly SavedSeries[];
  onDraw: (draw: SavedChartDraw) => void;
}) {
  let saved: Chart<'line', GraphData[]> | undefined;
  let drawnView: unknown[] | undefined;
  let extentBounds: Extent | undefined;
  const extents = new Map<string, Extent | undefined>();
  /** Reused across redraws, so Chart.js keeps each line's state and elements rather than rebuilding them. */
  const datasets = new Map<string, ChartDataset<'line', GraphData[]>>();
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
      let dataset = datasets.get(series.key);
      if (!dataset) {
        dataset = { label: series.key, data: [] };
        datasets.set(series.key, dataset);
      }
      const { start, end } = visibleSlice(series.times, x.min, x.max);
      dataset.data = thinToColumns(series.times, series.values, start, end, view);
      dataset.yAxisID = axisId;
      dataset.borderColor = color + SAVED_LINE.alpha;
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
    id: 'savedChart',
    afterUpdate(chart) {
      const series = source.series();
      const canvas = source.canvas();
      if (!series.length || !canvas) {
        destroy();
        return;
      }
      const target = saved?.canvas === canvas ? saved : create(canvas);
      const lines = linesOf(chart, series);
      const view = viewOf(chart, lines);
      if (sameView(drawnView, view)) return;
      const start = performance.now();
      const chartStart = mirror(chart, target, lines);
      drawnView = view;
      const end = performance.now();
      source.onDraw({ totalMs: end - start, chartMs: end - chartStart });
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
