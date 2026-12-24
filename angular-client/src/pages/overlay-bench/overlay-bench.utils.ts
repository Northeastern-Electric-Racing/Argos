import { SavedSeries } from 'src/pages/graph-page/graph/saved-chart.utils';

/** The graph-overlay spikes' shared synthetic load (#1090-#1093): 10 topics at 100 Hz, over a 20-minute saved graph. */
export const BENCH_TOPICS = 10;
export const BENCH_PERIOD_MS = 10;
export const SAVED_DURATION_MS = 20 * 60 * 1000;
/** The saved graph samples the same curves 1 s later, so its lines differ from the live ones. */
const SAVED_SHIFT_MS = 1000;

export const benchTopic = (i: number) => `Bench/T${i}`;

/** Topic i's value at time t (ms). */
export function benchValue(i: number, t: number): number {
  return 20 * i + 10 * Math.sin((2 * Math.PI * t) / ((5 + i) * 1000)) + 2 * Math.sin((2 * Math.PI * t) / 137);
}

/** The saved graph: every topic over SAVED_DURATION_MS at 100 Hz, its first sample at `start`. */
export function buildSavedGraph(start: number): SavedSeries[] {
  const count = SAVED_DURATION_MS / BENCH_PERIOD_MS;
  return Array.from({ length: BENCH_TOPICS }, (_, i) => {
    const times = new Float64Array(count);
    const values = new Float64Array(count);
    for (let k = 0; k < count; k++) {
      times[k] = start + k * BENCH_PERIOD_MS;
      values[k] = benchValue(i, times[k] + SAVED_SHIFT_MS);
    }
    // Keyed as the graph keys a single-value topic's live series
    return { key: `${benchTopic(i)} 0`, times, values };
  });
}

/** The sample times due from `next` up to `now`, every BENCH_PERIOD_MS, so a late timer catches up. */
export function dueTimes(next: number, now: number): number[] {
  const times: number[] = [];
  for (let t = next; t <= now; t += BENCH_PERIOD_MS) times.push(t);
  return times;
}

/** What two charts' alignment is read from: as a Chart.js chart has them. */
type ChartView = {
  chartArea: { left: number; top: number; right: number; bottom: number };
  canvas: { width: number; height: number };
  scales: Record<string, { min: number; max: number; getPixelForValue(value: number): number }>;
};

/**
 * How far out of line a saved chart is with the live chart over it: the largest gap between their plot areas, their
 * canvases' sizes, or the pixels they draw the live axes' ends and middle at, on each of the saved chart's scales. The
 * saved chart's x-axis is in the saved graph's own times, which are drawn `offsetMs` later on the live one.
 */
export function misalignmentPx(saved: ChartView, live: ChartView, offsetMs = 0): number {
  const gaps: number[] = [saved.canvas.width - live.canvas.width, saved.canvas.height - live.canvas.height];
  for (const side of ['left', 'top', 'right', 'bottom'] as const) gaps.push(saved.chartArea[side] - live.chartArea[side]);
  for (const [id, scale] of Object.entries(saved.scales)) {
    const liveScale = live.scales[id];
    if (!liveScale) return Infinity;
    for (const value of [liveScale.min, (liveScale.min + liveScale.max) / 2, liveScale.max]) {
      gaps.push(scale.getPixelForValue(id === 'x' ? value - offsetMs : value) - liveScale.getPixelForValue(value));
    }
  }
  return Math.max(...gaps.map(Math.abs));
}
