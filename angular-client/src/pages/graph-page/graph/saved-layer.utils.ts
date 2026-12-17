import type { Chart, Scale } from 'chart.js';
import { GraphData } from 'src/utils/types.utils';
import { SERIES_COLORS, yAxisIdFor } from './graph-chart.utils';

/** One line of a saved graph, ready for the GPU. */
export interface SavedSeries {
  /** The live series it compares with ("<topic> <index>"). */
  label: string;
  /**
   * Interleaved [time, value] pairs, the time in ms after the graph's start. Float32 holds about 7 digits: epoch ms
   * would round to ~2 minutes, while 20 minutes of offsets stay exact to well under a millisecond.
   */
  points: Float32Array;
  min: number;
  max: number;
}

/** A saved graph, laid out to be uploaded once and drawn under the live chart (see saved-layer.ts). */
export interface SavedGraph {
  /** Epoch ms its times count from. Moving it (e.g. to line the graph up with a live start) needs no re-upload. */
  start: number;
  durationMs: number;
  series: SavedSeries[];
}

/** Packs saved lines (each sorted by time) for the GPU, with times relative to the earliest point of any of them. */
export function toSavedGraph(lines: readonly { label: string; data: readonly GraphData[] }[]): SavedGraph {
  const filled = lines.filter(({ data }) => data.length > 0);
  const start = Math.min(...filled.map(({ data }) => data[0].x));
  const end = Math.max(...filled.map(({ data }) => data[data.length - 1].x));
  const series = filled.map(({ label, data }) => {
    const points = new Float32Array(data.length * 2);
    let min = Infinity;
    let max = -Infinity;
    data.forEach(({ x, y }, i) => {
      points[2 * i] = x - start;
      points[2 * i + 1] = y;
      min = Math.min(min, y);
      max = Math.max(max, y);
    });
    return { label, points, min, max };
  });
  return { start, durationMs: end - start, series };
}

/** A Chart.js scale's extent and the canvas pixels (CSS) its ends land on. */
export interface AxisGeometry {
  min: number;
  max: number;
  pixelAtMin: number;
  pixelAtMax: number;
}

/** The vertex shader's transform for one axis: clip = (stored - offset) * scale + bias. */
export interface AxisToClip {
  offset: number;
  scale: number;
  bias: number;
}

/**
 * The transform that puts values stored relative to `origin` where a linear Chart.js scale draws them, in a canvas
 * `length` CSS pixels long. The offset is subtracted first, in data units, so a deep zoom far from the origin keeps
 * float32's precision instead of cancelling two large clip-space numbers.
 */
export function axisToClip(axis: AxisGeometry, origin: number, length: number, vertical: boolean): AxisToClip {
  const range = axis.max - axis.min;
  const pixelsPerUnit = range === 0 ? 0 : (axis.pixelAtMax - axis.pixelAtMin) / range;
  // Canvas y grows downward, clip y upward
  const sign = vertical ? -1 : 1;
  return {
    offset: axis.min - origin,
    scale: (sign * 2 * pixelsPerUnit) / length,
    bias: sign * ((2 * axis.pixelAtMin) / length - 1)
  };
}

/** How opaque the saved lines are, so the live lines in the same colors read on top of them. */
export const SAVED_ALPHA = 0.55;

/** A `#rrggbb` series color at SAVED_ALPHA, premultiplied (WebGL canvases composite premultiplied). */
export function layerColor(hex: string): [number, number, number, number] {
  const n = parseInt(hex.slice(1, 7), 16);
  const channel = (shift: number) => (((n >> shift) & 255) / 255) * SAVED_ALPHA;
  return [channel(16), channel(8), channel(0), SAVED_ALPHA];
}

/**
 * The vertices of a saved line (times at even indices, sorted) to draw for the times `min`..`max`: those inside, and
 * one either side, so the segments crossing the plot's edges still draw. The GPU would clip the rest, but only after
 * running every vertex, which a software renderer pays for on the main thread.
 */
export function visibleVertices(points: Float32Array, min: number, max: number): { first: number; count: number } {
  const total = points.length / 2;
  const firstAtOrAfter = (time: number) => {
    let low = 0;
    let high = total;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (points[2 * middle] < time) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const first = Math.max(0, firstAtOrAfter(min) - 1);
  const end = Math.min(total, firstAtOrAfter(max) + 1);
  return { first, count: Math.max(0, end - first) };
}

/** Everything the saved layer's draw depends on; a frame whose view is unchanged needs no redraw. */
export interface LayerView {
  /** The canvas's size in device pixels. */
  width: number;
  height: number;
  /** The plot area in device pixels, from the bottom-left: x, y, width, height. */
  scissor: [number, number, number, number];
  series: { x: AxisToClip; y: AxisToClip; color: [number, number, number, number]; first: number; count: number }[];
}

/**
 * The saved layer's view for the chart as last drawn: its canvas, plot area, x scale, and each saved series' y scale
 * and color (in the graph's series order).
 */
export function buildLayerView(
  graph: SavedGraph,
  canvas: { width: number; height: number; pixelRatio: number },
  area: { left: number; top: number; right: number; bottom: number },
  x: AxisGeometry,
  ys: (AxisGeometry & { color: string })[]
): LayerView {
  const { width, height, pixelRatio } = canvas;
  // Chart.js floors the device size and draws at exactly pixelRatio, so this, not its CSS size, is what lines up
  const cssWidth = width / pixelRatio;
  const cssHeight = height / pixelRatio;
  const left = Math.round(area.left * pixelRatio);
  const right = Math.round(area.right * pixelRatio);
  const top = Math.round(area.top * pixelRatio);
  const bottom = Math.round(area.bottom * pixelRatio);
  const xToClip = axisToClip(x, graph.start, cssWidth, false);
  return {
    width,
    height,
    scissor: [left, height - bottom, right - left, bottom - top],
    series: ys.map((y, i) => ({
      x: xToClip,
      y: axisToClip(y, 0, cssHeight, true),
      color: layerColor(y.color),
      ...visibleVertices(graph.series[i].points, x.min - graph.start, x.max - graph.start)
    }))
  };
}

const geometryOf = (scale: Scale): AxisGeometry => ({
  min: scale.min,
  max: scale.max,
  pixelAtMin: scale.getPixelForValue(scale.min),
  pixelAtMax: scale.getPixelForValue(scale.max)
});

/**
 * The saved layer's view of a chart as last laid out: each saved series against its live series' y-axis and in its
 * color, or the first axis and a palette color while it has no live series.
 */
export function chartLayerView(chart: Chart, graph: SavedGraph): LayerView {
  const { datasets } = chart.data;
  const ys = graph.series.map(({ label }, i) => {
    const index = datasets.findIndex((dataset) => dataset.label === label);
    const scale = (index >= 0 && chart.scales[chart.getDatasetMeta(index).yAxisID ?? 'y']) || chart.scales['y'];
    const color = index >= 0 ? (datasets[index].borderColor as string) : SERIES_COLORS[i % SERIES_COLORS.length];
    return { ...geometryOf(scale), color };
  });
  const { width, height } = chart.canvas;
  return buildLayerView(
    graph,
    { width, height, pixelRatio: chart.currentDevicePixelRatio },
    chart.chartArea,
    geometryOf(chart.scales['x']),
    ys
  );
}

/**
 * The value range the saved graph needs on each y-axis, so its lines fit: every series on the shared axis, or with an
 * axis per series, each on its live series' axis (the first, when it has no live series).
 */
export function savedYLimits(
  graph: SavedGraph | undefined,
  keys: readonly string[],
  multipleYAxes: boolean
): Record<string, { min: number; max: number }> {
  const limits: Record<string, { min: number; max: number }> = {};
  for (const { label, min, max } of graph?.series ?? []) {
    const id = yAxisIdFor(Math.max(0, keys.indexOf(label)), multipleYAxes);
    const current = limits[id];
    limits[id] = { min: Math.min(min, current?.min ?? min), max: Math.max(max, current?.max ?? max) };
  }
  return limits;
}
