// The saved layer's drawing, run in its web worker (saved-layer.worker.ts). No DOM: plain Canvas 2D calls on the
// worker's OffscreenCanvas, from the saved series' typed arrays.
import { FromWorker, PlotArea, Range, SavedLayerView, SavedSeries, ToWorker } from './saved-layer.protocol';

/** The 2D context calls the saved layer makes: an OffscreenCanvas's in the worker, a canvas's in specs. */
type Context2D = Pick<
  OffscreenCanvasRenderingContext2D,
  | 'setTransform'
  | 'clearRect'
  | 'save'
  | 'restore'
  | 'beginPath'
  | 'rect'
  | 'clip'
  | 'moveTo'
  | 'lineTo'
  | 'stroke'
  | 'lineWidth'
  | 'strokeStyle'
  | 'globalAlpha'
  | 'lineJoin'
>;

/**
 * Thinner and fainter than the live lines (3 px, opaque), so the saved graph reads as the reference behind them. One
 * device pixel at any pixel ratio, not scaled by it: Skia strokes that as a hairline, its fast path. In software
 * raster a 2 device px stroke of these min-max paths took 45-120 ms per draw at 1x and about 300 ms at 2x, against
 * 5-12 ms (#1092).
 */
const SAVED_LINE_WIDTH = 1;
const SAVED_ALPHA = 0.55;
/** For a saved series with no live series of its key, so no live color to share. */
const FALLBACK_COLOR = '#9e9e9e';

/** Index of the first sample at or after `x` in times sorted ascending; the length when there is none. */
export function lowerBound(xs: Float64Array, x: number): number {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (xs[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The size buildPath's output needs for a plot area: four points per pixel column, and one beyond each edge. */
export function pathCapacity(area: PlotArea, dpr = 1): number {
  const columns = Math.ceil((area.right - area.left) * dpr) + 2;
  return 2 * (4 * columns + 2);
}

/**
 * Writes the pixel path of one saved series in the window into `out` as x, y pairs, and returns how many points it
 * wrote. Each pixel column keeps its first, lowest, highest and last sample, in order (Chart.js' min-max
 * decimation), so a 120k-sample series costs one pass over the samples in the window and a path of a few points per
 * column. The samples just beyond each edge are kept too, so the line runs to the plot's border.
 */
export function buildPath(
  xs: Float64Array,
  ys: Float32Array,
  xRange: Range,
  yRange: Range,
  area: PlotArea,
  out: Float32Array
): number {
  const n = xs.length;
  if (n === 0 || xs[0] > xRange.max || xs[n - 1] < xRange.min) return 0;
  const start = Math.max(0, lowerBound(xs, xRange.min) - 1);
  const end = Math.min(n, lowerBound(xs, xRange.max) + 1);
  const sx = (area.right - area.left) / (xRange.max - xRange.min);
  const sy = (area.bottom - area.top) / (yRange.max - yRange.min);

  let count = 0;
  const push = (i: number) => {
    out[2 * count] = area.left + (xs[i] - xRange.min) * sx;
    out[2 * count + 1] = area.bottom - (ys[i] - yRange.min) * sy;
    count++;
  };
  let first = start;
  let last = start;
  let lowest = start;
  let highest = start;
  // first <= the earlier extreme <= the later one <= last, so each is pushed once, in order
  const flush = () => {
    const [a, b] = lowest < highest ? [lowest, highest] : [highest, lowest];
    push(first);
    if (a > first) push(a);
    if (b > a) push(b);
    if (last > b) push(last);
  };

  let column = Math.floor(area.left + (xs[start] - xRange.min) * sx);
  for (let i = start + 1; i < end; i++) {
    const c = Math.floor(area.left + (xs[i] - xRange.min) * sx);
    if (c !== column) {
      flush();
      column = c;
      first = last = lowest = highest = i;
    } else {
      last = i;
      if (ys[i] < ys[lowest]) lowest = i;
      else if (ys[i] > ys[highest]) highest = i;
    }
  }
  flush();
  return count;
}

export function seriesExtent(ys: Float32Array): Range {
  let min = Infinity;
  let max = -Infinity;
  for (const y of ys) {
    if (y < min) min = y;
    if (y > max) max = y;
  }
  return { min, max };
}

/**
 * Draws the saved series as the live chart shows its own: on each live series' y-axis, in its color, left out while
 * the legend hides it, and clipped to the plot area. Drawn in device pixels. `out` holds pathCapacity(area, dpr).
 */
export function drawSavedLayer(
  ctx: Context2D,
  series: readonly SavedSeries[],
  view: SavedLayerView,
  out: Float32Array
): void {
  const { dpr } = view;
  const area = {
    left: view.area.left * dpr,
    top: view.area.top * dpr,
    right: view.area.right * dpr,
    bottom: view.area.bottom * dpr
  };
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, view.width, view.height);
  ctx.save();
  ctx.beginPath();
  ctx.rect(area.left, area.top, area.right - area.left, area.bottom - area.top);
  ctx.clip();
  ctx.lineWidth = SAVED_LINE_WIDTH;
  ctx.globalAlpha = SAVED_ALPHA;
  ctx.lineJoin = 'round';
  for (const { key, x, y } of series) {
    const live = view.series[key];
    if (live?.hidden) continue;
    const count = buildPath(x, y, view.x, live ?? view.fallback, area, out);
    if (count < 2) continue;
    ctx.beginPath();
    ctx.moveTo(out[0], out[1]);
    for (let i = 1; i < count; i++) ctx.lineTo(out[2 * i], out[2 * i + 1]);
    ctx.strokeStyle = live?.color ?? FALLBACK_COLOR;
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * The worker's side of the protocol. It keeps the saved series, answers new ones with their value ranges, and draws
 * views as soon as `schedule` lets it: views that arrive meanwhile replace the one waiting, so it only ever draws the
 * latest. It says which (by seq) from its next task, after the canvas has rasterized and committed the frame.
 */
export function createWorkerHandler(
  post: (message: FromWorker) => void,
  schedule: (task: () => void) => void
): (message: ToWorker) => void {
  let canvas: OffscreenCanvas | undefined;
  let ctx: Context2D | null = null;
  let series: SavedSeries[] = [];
  let waiting: { seq: number; view: SavedLayerView } | undefined;
  let out = new Float32Array(0);

  const draw = () => {
    const job = waiting;
    waiting = undefined;
    if (!job || !canvas || !ctx) return;
    const startedAt = performance.now();
    const { view } = job;
    // No resize events on an OffscreenCanvas: it follows the live canvas's size with each view
    if (canvas.width !== view.width) canvas.width = view.width;
    if (canvas.height !== view.height) canvas.height = view.height;
    const capacity = pathCapacity(view.area, view.dpr);
    if (out.length < capacity) out = new Float32Array(capacity);
    drawSavedLayer(ctx, series, view, out);
    const scriptMs = performance.now() - startedAt;
    schedule(() => {
      const committedAt = performance.now();
      post({
        type: 'drawn',
        seq: job.seq,
        drawnAt: performance.timeOrigin + committedAt,
        drawMs: committedAt - startedAt,
        scriptMs
      });
    });
  };

  return (message) => {
    switch (message.type) {
      case 'init':
        ({ canvas } = message);
        ctx = canvas.getContext('2d');
        break;
      case 'series':
        ({ series } = message);
        post({ type: 'extents', extents: Object.fromEntries(series.map(({ key, y }) => [key, seriesExtent(y)])) });
        break;
      case 'view':
        if (!waiting) schedule(draw);
        waiting = message;
        break;
    }
  };
}
