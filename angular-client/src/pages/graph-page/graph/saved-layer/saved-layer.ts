// The saved layer's main-thread side: a canvas under the live chart whose drawing is handed to a web worker
// (saved-layer.worker.ts), along with the saved series. The main thread only tells the worker what the live chart
// shows (its view) each time that changes, so the saved layer's redraws after a zoom or pan never run here.
import type { Chart } from 'chart.js';
import { FromWorker, Range, SavedLayerView, SavedSeries, ToWorker } from './saved-layer.protocol';

/**
 * A draw the worker committed: how long it took, in all and in drawing calls alone (see the 'drawn' message), and how
 * long after each view it covers was posted it landed.
 */
export type SavedLayerDrawn = { drawMs: number; scriptMs: number; lagsMs: number[] };

export type SavedLayerCallbacks = {
  /** Each saved series' value range, once the worker has the series, so the y-axes can take it in. */
  onExtents: (extents: ReadonlyMap<string, Range>) => void;
  onDrawn: (drawn: SavedLayerDrawn) => void;
};

export type SavedLayer = {
  /** Hands the series to the worker, transferring their buffers (they are left empty here). */
  setSeries(series: SavedSeries[]): void;
  /** Posts the live chart's view to the worker if it changed since the last one; call after each live draw. */
  follow(chart: Chart): void;
  destroy(): void;
};

const rangeOf = ({ min, max }: Range): Range => ({ min, max });

/** What the live chart shows: its plot area, canvas size and scale ranges, and each series' axis, color and visibility. */
export function readView(chart: Chart): SavedLayerView {
  const { left, top, right, bottom } = chart.chartArea;
  const series: SavedLayerView['series'] = {};
  chart.data.datasets.forEach((dataset, index) => {
    const scale = chart.scales[chart.getDatasetMeta(index).yAxisID ?? 'y'];
    if (!scale || dataset.label === undefined) return;
    series[dataset.label] = {
      ...rangeOf(scale),
      color: dataset.borderColor as string,
      hidden: !chart.isDatasetVisible(index)
    };
  });
  return {
    width: chart.canvas.width,
    height: chart.canvas.height,
    dpr: chart.currentDevicePixelRatio,
    area: { left, top, right, bottom },
    x: rangeOf(chart.scales['x']),
    series,
    fallback: rangeOf(chart.scales['y'])
  };
}

const sameFields = <T extends object>(a: T, b: T): boolean =>
  (Object.keys(a) as (keyof T)[]).every((key) => a[key] === b[key]);

function sameView(a: SavedLayerView, b: SavedLayerView): boolean {
  return (
    a.width === b.width &&
    a.height === b.height &&
    a.dpr === b.dpr &&
    sameFields(a.area, b.area) &&
    sameFields(a.x, b.x) &&
    sameFields(a.fallback, b.fallback) &&
    Object.keys(a.series).length === Object.keys(b.series).length &&
    Object.entries(a.series).every(([key, series]) => key in b.series && sameFields(series, b.series[key]))
  );
}

/**
 * Hands `canvas` to a new saved-layer worker. `makeWorker` and `now` are for specs: the worker is bundled by the
 * Angular builder from the `new Worker(new URL(...))` below, and `now` is on performance.timeOrigin, as the worker's
 * draw times are, so lags compare across the two threads.
 */
export function createSavedLayer(
  canvas: HTMLCanvasElement,
  callbacks: SavedLayerCallbacks,
  {
    makeWorker = () => new Worker(new URL('./saved-layer.worker', import.meta.url), { type: 'module' }),
    now = () => performance.timeOrigin + performance.now()
  }: { makeWorker?: () => Worker; now?: () => number } = {}
): SavedLayer {
  const worker = makeWorker();
  const post = (message: ToWorker, transfer: Transferable[] = []) => worker.postMessage(message, transfer);
  const offscreen = canvas.transferControlToOffscreen();
  post({ type: 'init', canvas: offscreen }, [offscreen]);

  let last: SavedLayerView | undefined;
  let seq = 0;
  /** When each view not yet drawn was posted, by seq (in order). */
  const posted = new Map<number, number>();

  worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
    if (data.type === 'extents') {
      callbacks.onExtents(new Map(Object.entries(data.extents)));
      return;
    }
    // The worker draws the latest view it has, which covers every view posted before it
    const lagsMs: number[] = [];
    posted.forEach((postedAt, postedSeq) => {
      if (postedSeq > data.seq) return;
      lagsMs.push(data.drawnAt - postedAt);
      posted.delete(postedSeq);
    });
    callbacks.onDrawn({ drawMs: data.drawMs, scriptMs: data.scriptMs, lagsMs });
  };

  return {
    setSeries(series) {
      // Series may share a buffer, which may be listed only once
      const buffers = new Set(series.flatMap(({ x, y }) => [x.buffer, y.buffer]));
      post({ type: 'series', series }, [...buffers] as ArrayBuffer[]);
      last = undefined;
    },
    follow(chart) {
      const view = readView(chart);
      if (last && sameView(last, view)) return;
      // The worker sizes its canvas's pixels; its CSS size is the placeholder's, so it is matched here
      canvas.style.width = `${chart.width}px`;
      canvas.style.height = `${chart.height}px`;
      last = view;
      seq++;
      posted.set(seq, now());
      post({ type: 'view', seq, view });
    },
    destroy() {
      worker.terminate();
    }
  };
}
