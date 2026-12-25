import { Chart, type ChartConfiguration, type ChartOptions, type Plugin } from 'chart.js';
import { GraphData } from 'src/utils/types.utils';
import { tw } from 'src/ui/recipes/tw';
import { SERIES_COLORS } from './graph-chart.utils';
import {
  clipOf,
  Extent,
  Fit,
  fitPicture,
  MAX_TILE_SHARE,
  Picture,
  placeTile,
  PlotView,
  startPicture,
  tilesInView,
  tileTimes
} from './saved-tiles.utils';

/**
 * A saved graph's series: sample times (epoch ms, sorted) and their values, keyed like the live series it overlays
 * ("<topic> <index>"). Two flat buffers hold a 20-minute 100 Hz Run's 120k samples, rather than 120k objects.
 */
export type SavedSeries = { key: string; times: Float64Array; values: Float64Array };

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

/** Whether two views (see flatten) are the same, so tiles placed for one still fit the other. */
export function sameView(a: readonly unknown[] | undefined, b: readonly unknown[]): boolean {
  return a !== undefined && a.length === b.length && a.every((value, i) => value === b[i]);
}

/**
 * How far apart (CSS px) the saved and live charts may draw the same thing before it counts as out of line, besides
 * the half device pixel a sliding tile is rounded by (see placeTile).
 */
export const ALIGNMENT_TOLERANCE_PX = 0.5;

/** One number the two charts disagree on: what was measured, and its value in each. */
export type Mismatch = { measure: string; live: number; saved: number };

/** What alignment is read from, as a Chart.js chart has it (a plain object in tests). */
export type AlignedChart = {
  chartArea: { left: number; top: number; right: number; bottom: number };
  scales: Record<string, { min: number; max: number; getPixelForValue(value: number): number }>;
};

/** A tile as placed over the live chart: its chart, the plot area and times it was drawn for, and where it was put. */
export type PlacedTile = { chart: AlignedChart; area: AlignedChart['chartArea']; times: Extent; x: number; fit: Fit };

/** A canvas's box on the page, as getBoundingClientRect() gives it. */
export type Box = { left: number; top: number; width: number; height: number };

/** No mismatch when the two values are within the tolerance. Written so that NaN (a broken scale) fails. */
function compare(measure: string, live: number, saved: number, tolerance = ALIGNMENT_TOLERANCE_PX): Mismatch[] {
  return Math.abs(saved - live) <= tolerance ? [] : [{ measure, live, saved }];
}

const SIDES = ['left', 'top', 'right', 'bottom'] as const;
const ENDS = ['min', 'max'] as const;

/**
 * Where a tile is out of line with the live chart, from numbers Chart.js already holds (no DOM layout read): its plot
 * area's four sides, and, as placed, the pixels its first and last times and each live y-axis's min and max land on.
 * About ten numbers; empty when all are in tolerance. `offsetMs` is how much later the live chart shows a saved time.
 */
export function measureAlignment(live: AlignedChart, tile: PlacedTile, dpr: number, offsetMs = 0): Mismatch[] {
  const { chart, area, times, x, fit } = tile;
  const mismatches = SIDES.flatMap((side) => compare(`tile.chartArea.${side}`, area[side], chart.chartArea[side]));
  for (const [id, scale] of Object.entries(chart.scales)) {
    const liveScale = live.scales[id];
    if (!liveScale) {
      mismatches.push({ measure: `scale ${id} (missing from the live chart)`, live: NaN, saved: NaN });
      continue;
    }
    for (const end of ENDS) {
      const measure = `${id}.getPixelForValue(${end})`;
      if (id === 'x') {
        const placed = x + fit.scaleX * scale.getPixelForValue(times[end]);
        const tolerance = ALIGNMENT_TOLERANCE_PX + 0.5 / dpr;
        mismatches.push(...compare(measure, liveScale.getPixelForValue(times[end] + offsetMs), placed, tolerance));
      } else {
        const placed = fit.y + fit.scaleY * scale.getPixelForValue(liveScale[end]);
        mismatches.push(...compare(measure, liveScale.getPixelForValue(liveScale[end]), placed));
      }
    }
  }
  return mismatches;
}

/** Where a tile's canvas sits on the page, out of line with the part of the live canvas it goes under. */
export function measurePlacement(live: Box, saved: Box): Mismatch[] {
  return (['left', 'top', 'width', 'height'] as const).flatMap((side) => compare(`canvas.${side}`, live[side], saved[side]));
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

/** What the saved lines are held to: the live chart's plot area, size and ranges, in the saved graph's own times. */
function plotViewOf(chart: Chart<'line'>, lines: SavedLine[], offsetMs: number): PlotView {
  const { chartArea, height, currentDevicePixelRatio: dpr, scales } = chart;
  const { left, top, right, bottom } = chartArea;
  const rangeOf = (id: string): Extent => ({ min: scales[id].min, max: scales[id].max });
  const x = rangeOf('x');
  return {
    ...{ left, top, right, bottom, height, dpr },
    x: { min: x.min - offsetMs, max: x.max - offsetMs },
    y: new Map(lines.map(({ axisId }) => [axisId, rangeOf(axisId)])),
    look: lines.map(({ series, axisId, color }) => `${series.key} ${axisId} ${color}`).join('\n')
  };
}

/** Whether a view has room for a plot and ranges to draw on it: not so on a hidden page, or with y limits both the same. */
function isDrawable({ left, right, top, bottom, x, y }: PlotView): boolean {
  const isRange = ({ min, max }: Extent) => Number.isFinite(max - min) && max !== min;
  return right > left && bottom > top && [x, ...y.values()].every(isRange);
}

/** A view as a flat list, to compare with the last one (see sameView). */
function flatten({ y, x, ...rest }: PlotView): unknown[] {
  return [...Object.values(rest), x.min, x.max, ...Array.from(y.values()).flatMap(({ min, max }) => [min, max])];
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
 * A saved tile's configuration: a line chart that draws only its lines. It takes no events, so the live chart on top
 * keeps every gesture, and runs none of the globally registered plugins (legend, tooltip, zoom, decimation). Not
 * responsive: it is sized as it is drawn (see drawTile).
 */
function tileConfig(): ChartConfiguration<'line', GraphData[]> {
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
    }
  };
}

const TILE_CLASS = tw('absolute top-0 left-0 origin-top-left will-change-transform');
/** How far past a tile's edges (px) its lines are drawn from, so a corner just outside looks the same from inside. */
const TILE_APRON_PX = 2;
/** Undrawn tiles kept for the next to need one, rather than made anew. */
const SPARE_TILES = 2;

/** Runs `work` once the browser is idle, or soon where it can't say when that is (Safari); returns a cancel. */
function whenIdle(work: () => void): () => void {
  if (typeof requestIdleCallback !== 'function') {
    const timer = setTimeout(work);
    return () => clearTimeout(timer);
  }
  const id = requestIdleCallback(work, { timeout: 500 });
  return () => cancelIdleCallback(id);
}

/** How long a redraw of saved tiles took: in all, and in Chart.js's update and draw alone (not thinning). */
export type SavedChartDraw = { totalMs: number; chartMs: number };

/** A picture and its tiles drawn so far, by index. A tile no saved line crosses has no chart. */
type Drawing = { picture: Picture; tiles: Map<number, Chart<'line', GraphData[]> | undefined> };

/**
 * A saved graph drawn by Chart.js under the live chart's (transparent) canvas, wider than the view, so that a live
 * window scrolling with the newest data slides the finished picture along instead of redrawing it every frame.
 *
 * The picture is a row of narrow tiles, each a small chart on its own canvas. A plugin on the live chart reads its
 * plot area and scales after every update and moves the tiles to match with a CSS transform, in the same frame:
 * - The window scrolled (or panned): the tiles slide. The next one is drawn once the browser is idle, before it shows.
 * - A scale changed by up to 2x (a y-axis range or the width of its labels, a small zoom in): the tiles stretch to it,
 *   which is as exact, while a sharp picture is drawn out of sight a tile at a time, then takes their place.
 * - Anything else (a bigger zoom, one that shows more than is drawn, a resize, a new look, y-axes that changed each in
 *   their own way): the tiles in view are redrawn at once.
 *
 * `fitY` fits the live y-axes to the saved lines in view too, so the saved graph is never clipped.
 *
 * Each time tiles move, an alignment guard checks that they line up with the live chart (see keepInLine). Out of line,
 * they are hidden at once and rebuilt once; still out, they stay hidden for good and `onMisaligned` tells the page,
 * rather than ever showing saved lines at the wrong times or values.
 */
export function createSavedChart(source: {
  /** The empty box under the live canvas that the tiles go in. */
  layer: () => HTMLElement | undefined;
  series: () => readonly SavedSeries[];
  /** How much later than its own times the saved graph is drawn. Only the axis it is read against moves. */
  offsetMs: () => number;
  /** Whether the window scrolls with the newest data, so the time after it is the next to show. */
  following: () => boolean;
  onDraw: (draw: SavedChartDraw) => void;
  onMisaligned: (mismatches: Mismatch[]) => void;
}) {
  /** The live chart as of its last update that moved something, and what it holds the saved lines to. */
  let held: { chart: Chart<'line'>; view: PlotView; lines: SavedLine[]; offsetMs: number } | undefined;
  let heldView: unknown[] | undefined;
  let layer: HTMLElement | undefined;
  /** The layer's left, width and height, as last set. */
  let layerSize = '';
  let shown: Drawing | undefined;
  /** A sharp picture being drawn out of sight, to take over from one shown stretched. */
  let next: Drawing | undefined;
  const spare: Chart<'line', GraphData[]>[] = [];
  let cancelIdle: (() => void) | undefined;
  /** Tiles drawn since the last report: reported once they are placed, so whoever hears finds them in line. */
  let unreported: SavedChartDraw | undefined;
  /** At most one rebuild for the graph's lifetime, so a lasting fault can't make it retry forever. */
  let rebuilt = false;
  /** Set when the saved lines were still out of line after the rebuild: they aren't drawn again in this graph. */
  let gaveUp = false;
  let extentBounds: Extent | undefined;
  const extents = new Map<string, Extent | undefined>();

  function hide(tile: Chart<'line', GraphData[]>): void {
    tile.canvas.style.visibility = 'hidden';
  }

  /** Puts a drawing's tiles out of sight, for reuse. */
  function retire(drawing: Drawing | undefined): void {
    for (const tile of drawing?.tiles.values() ?? []) {
      if (!tile) continue;
      hide(tile);
      spare.push(tile);
    }
  }

  function dropSpares(keep: number): void {
    for (const tile of spare.splice(keep)) {
      const { canvas } = tile;
      tile.destroy();
      canvas.remove();
    }
  }

  function destroy(): void {
    cancelIdle?.();
    cancelIdle = undefined;
    retire(shown);
    retire(next);
    dropSpares(0);
    shown = undefined;
    next = undefined;
    held = undefined;
    heldView = undefined;
  }

  function createTile(): Chart<'line', GraphData[]> {
    const canvas = document.createElement('canvas');
    canvas.className = TILE_CLASS;
    // Before the chart draws: a tile is only shown once it is placed
    canvas.style.visibility = 'hidden';
    layer!.append(canvas);
    return new Chart(canvas, tileConfig());
  }

  /** Draws tile `index` of a drawing, from the saved samples in it. Returns the time Chart.js took, after thinning. */
  function drawTile({ picture, tiles }: Drawing, index: number, lines: SavedLine[]): number {
    const times = tileTimes(picture, index);
    const apron = TILE_APRON_PX * picture.msPerPx;
    const width = picture.tileWidth;
    const slices = lines.map(({ series }) => visibleSlice(series.times, times.min - apron, times.max + apron));
    // A lone sample draws no line: past the end of the saved graph, or before its start
    if (slices.every(({ start, end }) => end - start < 2)) {
      tiles.set(index, undefined);
      return 0;
    }
    const tile = spare.pop() ?? createTile();
    const options = tile.config.options!;
    // With no axis, legend or title shown, the plot area is the canvas less this padding: the live chart's rows.
    // autoPadding would widen any side under half a line's width.
    options.layout = {
      autoPadding: false,
      padding: { left: 0, top: picture.top, right: 0, bottom: picture.height - picture.bottom }
    };
    const scales: Record<string, ReturnType<typeof hiddenScale>> = { x: hiddenScale('x', times.min, times.max) };
    for (const [id, { min, max }] of picture.y) scales[id] = hiddenScale('y', min, max);
    options.scales = scales as NonNullable<typeof options.scales>;
    tile.data.datasets = lines.map(({ series, axisId, color }, i) => ({
      label: series.key,
      data: thinToColumns(series.times, series.values, slices[i].start, slices[i].end, { ...times, width }),
      yAxisID: axisId,
      borderColor: color + SAVED_LINE.alpha
    }));
    const chartStart = performance.now();
    if (tile.width !== width || tile.height !== picture.height || tile.currentDevicePixelRatio !== picture.dpr) {
      // A resize updates and draws the chart itself, reading the device pixel ratio from the window as the live one does
      tile.resize(width, picture.height);
    } else {
      tile.update('none');
    }
    tiles.set(index, tile);
    return performance.now() - chartStart;
  }

  /** The first tile a drawing lacks to cover the view, and, with `ahead`, the time a scrolling window shows next. */
  function missingTile({ picture, tiles }: Drawing, fit: Fit, view: PlotView, ahead = false): number | undefined {
    const { first, last } = tilesInView(picture, fit, view);
    for (let index = first; index <= last + (ahead ? 1 : 0); index++) {
      if (!tiles.has(index)) return index;
    }
    return undefined;
  }

  /** Draws the tiles a drawing lacks, up to `limit` of them. */
  function drawMissing(drawing: Drawing, fit: Fit, { ahead = false, limit = Infinity } = {}): void {
    const { view, lines } = held!;
    const start = performance.now();
    let chartMs = 0;
    let drawn = 0;
    for (; drawn < limit; drawn++) {
      const index = missingTile(drawing, fit, view, ahead);
      if (index === undefined) break;
      chartMs += drawTile(drawing, index, lines);
    }
    if (drawn) unreported = { totalMs: performance.now() - start, chartMs };
  }

  function reportDraw(): void {
    if (unreported) source.onDraw(unreported);
    unreported = undefined;
  }

  /** Whether a saved line in view runs past the y range a picture was drawn with, so its tiles have it cut off. */
  function cutOff(picture: Picture, { view, lines }: NonNullable<typeof held>): boolean {
    return lines.some(({ series, axisId }) => {
      const drawn = picture.y.get(axisId)!;
      const now = view.y.get(axisId)!;
      if (now.min >= drawn.min && now.max <= drawn.max) return false;
      const extent = seriesExtent(series.times, series.values, view.x.min, view.x.max);
      return !!extent && (Math.max(extent.min, now.min) < drawn.min || Math.min(extent.max, now.max) > drawn.max);
    });
  }

  /** A picture that fits the view with no stretch, so far undrawn. */
  const sharpDrawing = (): Drawing => ({ picture: startPicture(held!.view), tiles: new Map() });
  const fitOf = (drawing: Drawing | undefined) => drawing && fitPicture(drawing.picture, held!.view);

  /** Covers the view with the picture shown, slid or stretched to it, or a new one where neither would do. */
  function cover(): void {
    let fit = fitOf(shown);
    if (fit && !fit.exact && (missingTile(shown!, fit, held!.view) !== undefined || cutOff(shown!.picture, held!))) {
      fit = undefined;
    }
    if (fit?.exact || !fit) {
      // Whatever `next` was drawn for, the picture shown will be sharp; finish `next` if it is that picture
      const ready = !fit && fitOf(next)?.exact ? next : undefined;
      if (next !== ready) retire(next);
      next = undefined;
      if (!fit) {
        retire(shown);
        shown = ready ?? sharpDrawing();
        fit = fitOf(shown)!;
      }
    }
    drawMissing(shown!, fit);
    place();
  }

  /** Moves the tiles shown to where the view has them, and retires those left behind. */
  function place(): void {
    const { picture, tiles } = shown!;
    const { view } = held!;
    const fit = fitOf(shown)!;
    const { first, last } = tilesInView(picture, fit, view);
    const clipLeft = clipOf(view).left;
    for (const [index, tile] of tiles) {
      if (index < first - 1 || index > last + 1) {
        tiles.delete(index);
        retire({ picture, tiles: new Map([[index, tile]]) });
      } else if (tile) {
        const x = placeTile(picture, fit, view, index) - clipLeft;
        const { style } = tile.canvas;
        style.transform = fit.exact ? `translateX(${x}px)` : `matrix(${fit.scaleX}, 0, 0, ${fit.scaleY}, ${x}, ${fit.y})`;
        style.visibility = '';
      }
    }
    dropSpares(SPARE_TILES);
  }

  /** Whether tiles are left to draw before they are needed. */
  function pending(): boolean {
    const fit = held && fitOf(shown);
    if (!fit) return false;
    return !fit.exact || (source.following() && missingTile(shown!, fit, held!.view, true) !== undefined);
  }

  /** Draws one such tile: of a sharp picture while the one shown is stretched, else the next to scroll into view. */
  function drawAhead(): void {
    const ahead = source.following();
    const fit = fitOf(shown)!;
    if (fit.exact) {
      drawMissing(shown!, fit, { ahead, limit: 1 });
      place();
      return;
    }
    if (!fitOf(next)?.exact) {
      retire(next);
      next = sharpDrawing();
    }
    const nextFit = fitOf(next)!;
    drawMissing(next!, nextFit, { ahead, limit: 1 });
    if (missingTile(next!, nextFit, held!.view, ahead) === undefined) {
      retire(shown);
      shown = next;
      next = undefined;
      place();
    }
  }

  /** Draws the tiles needed soon one at a time, each when the browser is idle, so none delays a live frame. */
  function drawAheadWhenIdle(): void {
    if (cancelIdle || !pending()) return;
    cancelIdle = whenIdle(() => {
      cancelIdle = undefined;
      if (!pending()) return;
      drawAhead();
      if (!keepInLine(false)) return;
      reportDraw();
      drawAheadWhenIdle();
    });
  }

  /** Sizes the tiles' box to the plot's width and the canvas's height. Returns whether it changed. */
  function sizeLayer(view: PlotView): boolean {
    const { left, right } = clipOf(view);
    const size = `left: ${left}px; width: ${right - left}px; height: ${view.height}px`;
    if (size === layerSize) return false;
    layerSize = size;
    layer!.style.cssText = size;
    return true;
  }

  /**
   * Where the tiles shown are out of line with the live chart: always their plot areas and scales (cheap); with
   * `placed`, also their boxes on the page, which forces a layout, so only once the layer is new or resized.
   */
  function misalignment(placed: boolean): Mismatch[] {
    const { chart, view, offsetMs } = held!;
    const { picture, tiles } = shown!;
    const fit = fitOf(shown)!;
    const area = { left: 0, top: picture.top, right: picture.tileWidth, bottom: picture.bottom };
    const page = placed ? chart.canvas.getBoundingClientRect() : undefined;
    return Array.from(tiles).flatMap(([index, tile]) => {
      if (!tile) return [];
      const x = placeTile(picture, fit, view, index);
      const placedTile = { chart: tile, area, times: tileTimes(picture, index), x, fit };
      const mismatches = measureAlignment(chart, placedTile, view.dpr, offsetMs);
      if (page) {
        const width = picture.tileWidth * fit.scaleX;
        const box = { left: page.left + x, top: page.top + fit.y, width, height: view.height * fit.scaleY };
        mismatches.push(...measurePlacement(box, tile.canvas.getBoundingClientRect()));
      }
      return mismatches;
    });
  }

  /**
   * The alignment guard, run each time tiles are placed. In line: true. Out of line: hides them at once (this runs
   * before the browser paints), logs the mismatches, and destroys and redraws them, once in the graph's lifetime. New
   * tiles in line are shown again (true); otherwise the saved graph stays hidden, and the page is told (false).
   */
  function keepInLine(placed: boolean): boolean {
    let mismatches = misalignment(placed);
    if (mismatches.length === 0) return true;
    layer!.style.visibility = 'hidden';
    console.error('Saved graph is out of line with the live graph:', mismatches);
    if (!rebuilt) {
      rebuilt = true;
      const holding = held;
      destroy();
      held = holding;
      cover();
      mismatches = misalignment(true);
      if (mismatches.length === 0) {
        layer!.style.visibility = '';
        return true;
      }
      console.error('Saved graph is still out of line after a rebuild; hiding it:', mismatches);
    }
    gaveUp = true;
    destroy();
    source.onMisaligned(mismatches);
    return false;
  }

  /**
   * The saved lines' value range on an axis in the x window being laid out; recomputed only when that moves. While the
   * window scrolls it takes in the next tile too, so an axis widens before a peak shows, not as it does, and a tile
   * drawn ahead has nothing cut off.
   */
  function axisExtent(chart: Chart<'line'>, axisId: string): Extent | undefined {
    // A saved graph that isn't shown doesn't stretch the live axes
    if (gaveUp) return undefined;
    const x = xBoundsOf(chart);
    const offsetMs = source.offsetMs();
    const ahead = source.following() ? (x.max - x.min) * MAX_TILE_SHARE : 0;
    const bounds = { min: x.min - offsetMs, max: x.max - offsetMs + ahead };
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
      const target = source.layer();
      if (gaveUp || !series.length || !target) {
        destroy();
        return;
      }
      if (target !== layer) {
        destroy();
        layer = target;
        layerSize = '';
      }
      const lines = linesOf(chart, series);
      const offsetMs = source.offsetMs();
      const view = plotViewOf(chart, lines, offsetMs);
      const flat = flatten(view);
      if (sameView(heldView, flat)) return;
      if (!isDrawable(view)) {
        destroy();
        return;
      }
      held = { chart, view, lines, offsetMs };
      heldView = flat;
      const resized = sizeLayer(view);
      cover();
      if (!keepInLine(resized)) return;
      reportDraw();
      drawAheadWhenIdle();
    },
    afterDestroy: destroy
  };

  return {
    plugin,
    /** Forgets what was drawn and the fitted ranges, so the next update redraws (the saved graph changed). */
    invalidate(): void {
      destroy();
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
    },
    /** Paints the saved lines as shown, sharp, onto another canvas's context at the live canvas's size, as for a PNG. */
    paint(context: CanvasRenderingContext2D): void {
      if (!shown || !held) return;
      while (!fitOf(shown)!.exact) drawAhead();
      const { view } = held;
      const { picture, tiles } = shown;
      const fit = fitOf(shown)!;
      const clip = clipOf(view);
      context.save();
      context.beginPath();
      context.rect(clip.left * view.dpr, 0, (clip.right - clip.left) * view.dpr, view.height * view.dpr);
      context.clip();
      for (const [index, tile] of tiles) {
        if (tile) context.drawImage(tile.canvas, Math.round(placeTile(picture, fit, view, index) * view.dpr), 0);
      }
      context.restore();
    }
  };
}

/** The x window the live chart is being laid out for: its options' bounds, set per frame and by zoom and pan. */
function xBoundsOf(chart: Chart<'line'>): Extent {
  const x = chart.config.options?.scales?.['x'];
  return { min: typeof x?.min === 'number' ? x.min : -Infinity, max: typeof x?.max === 'number' ? x.max : Infinity };
}
