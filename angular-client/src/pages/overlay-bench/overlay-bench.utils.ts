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

/** benchValue with its waves growing and shrinking over 40 s, so a shorter window's y range keeps changing. */
export function swingValue(i: number, t: number): number {
  const center = 20 * i;
  return center + (benchValue(i, t) - center) * (1 + 6 * Math.sin((Math.PI * t) / 40_000) ** 4);
}

/** The saved graph: every topic over SAVED_DURATION_MS at 100 Hz, its first sample at `start`. */
export function buildSavedGraph(start: number, valueAt = benchValue): SavedSeries[] {
  const count = SAVED_DURATION_MS / BENCH_PERIOD_MS;
  return Array.from({ length: BENCH_TOPICS }, (_, i) => {
    const times = new Float64Array(count);
    const values = new Float64Array(count);
    for (let k = 0; k < count; k++) {
      times[k] = start + k * BENCH_PERIOD_MS;
      values[k] = valueAt(i, times[k] + SAVED_SHIFT_MS);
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

/** A chart as drawn on the page: its scales, its own size (CSS px), and its canvas's box, moved or stretched. */
export type DrawnChart = {
  scales: Record<string, { min: number; max: number; getPixelForValue(value: number): number }>;
  width: number;
  height: number;
  box: { left: number; top: number; width: number; height: number };
};

/** Where on the page a chart draws a value of one of its scales. */
function pagePx({ scales, width, height, box }: DrawnChart, id: string, value: number): number {
  const px = scales[id].getPixelForValue(value);
  return id === 'x' ? box.left + (px * box.width) / width : box.top + (px * box.height) / height;
}

/**
 * How far out of line saved charts (one, or tiles side by side) are with the live chart over them: the largest gap on
 * the page between where each draws its own first, middle and last time, and the live y-axes' ends and middle, and
 * where the live chart does.
 */
export function largestMisalignmentPx(saved: readonly DrawnChart[], live: DrawnChart): number {
  const gaps = saved.flatMap((chart) =>
    Object.keys(chart.scales).flatMap((id) => {
      const range = id === 'x' ? chart.scales['x'] : live.scales[id];
      if (!range) return [Infinity];
      return [range.min, (range.min + range.max) / 2, range.max].map((value) =>
        Math.abs(pagePx(chart, id, value) - pagePx(live, id, value))
      );
    })
  );
  return Math.max(...gaps);
}
