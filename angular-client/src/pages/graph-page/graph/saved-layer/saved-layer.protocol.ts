// Messages between the graph (main thread) and the saved layer's web worker (saved-layer.worker.ts).

/**
 * One saved series, keyed like the live series it is compared with ("<topic> <value index>"). Times are epoch ms,
 * so they need doubles; values are only drawn, so singles are enough. The arrays' buffers are transferred to the
 * worker, which leaves them empty on the main thread.
 */
export type SavedSeries = { key: string; x: Float64Array; y: Float32Array };

export type Range = { min: number; max: number };

/** The live chart's plot area, in CSS pixels from the canvas's top-left corner. */
export type PlotArea = { left: number; top: number; right: number; bottom: number };

/** How the live chart shows one of its series: its y-axis' range, its color, and whether the legend hides it. */
export type SeriesView = Range & { color: string; hidden: boolean };

/** What the worker needs to draw the saved layer exactly under the live chart. */
export type SavedLayerView = {
  /** The live canvas's size in device pixels, and the ratio to CSS pixels. */
  width: number;
  height: number;
  dpr: number;
  area: PlotArea;
  /** The x-axis' range, in epoch ms. */
  x: Range;
  /** Per live series key. */
  series: Record<string, SeriesView>;
  /** The y range for a saved series with no live series of its key: the shared axis'. */
  fallback: Range;
};

export type ToWorker =
  | { type: 'init'; canvas: OffscreenCanvas }
  | { type: 'series'; series: SavedSeries[] }
  | { type: 'view'; seq: number; view: SavedLayerView };

export type FromWorker =
  /** Each saved series' value range, sent when the worker gets the series, so the y-axes can take it in. */
  | { type: 'extents'; extents: Record<string, Range> }
  /**
   * A draw's frame is committed: the view's seq, when (performance.timeOrigin-based ms), and how long it took, in all
   * (drawMs) and in the drawing calls alone (scriptMs). Chrome records Canvas 2D calls and rasterizes them when the
   * frame is committed, at the end of the worker's task, so most of a draw's cost can come after scriptMs.
   */
  | { type: 'drawn'; seq: number; drawnAt: number; drawMs: number; scriptMs: number };
