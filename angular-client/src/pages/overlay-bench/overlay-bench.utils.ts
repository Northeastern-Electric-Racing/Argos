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

/** The alignment task's Runs: when each launches, in ms after its graph starts. */
export const SAVED_LAUNCH_MS = 3_000;
const LAUNCH_HEIGHT = 12;
const BLIP = { beforeLaunchMs: 2_000, lengthMs: 400, height: 0.2 * LAUNCH_HEIGHT };

/** What sets one alignment-task Run apart from another: how hard it launches, and a throttle blip on T0 before it. */
export type LaunchRun = { scale: number; blip: boolean };

/** Topic i's value `sinceLaunch` ms after a Run's launch (negative before it): level, then a sharp rise and a swing. */
export function launchValue(i: number, sinceLaunch: number, { scale, blip }: LaunchRun): number {
  const base = 20 * i + 0.1 * Math.sin((2 * Math.PI * sinceLaunch) / 137);
  if (sinceLaunch < 0) {
    const intoBlip = (sinceLaunch + BLIP.beforeLaunchMs) / BLIP.lengthMs;
    const inBlip = blip && i === 0 && intoBlip > 0 && intoBlip < 1;
    return base + (inBlip ? BLIP.height * Math.sin(Math.PI * intoBlip) : 0);
  }
  const seconds = sinceLaunch / 1000;
  const swing = 0.6 + 0.4 * Math.cos((2 * Math.PI * seconds) / (4 + 0.3 * i));
  return base + scale * LAUNCH_HEIGHT * (1 - Math.exp(-seconds / 0.4)) * swing;
}

/** The alignment task's saved graph: the same span and rate as buildSavedGraph, launching SAVED_LAUNCH_MS in. */
export function buildSavedLaunch(start: number): SavedSeries[] {
  return buildSavedGraph(start).map(({ key, times }, i) => ({
    key,
    times,
    values: times.map((t) => launchValue(i, t - start - SAVED_LAUNCH_MS, { scale: 1, blip: false }))
  }));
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
 * canvases' sizes, or the pixels they draw the live axes' ends and middle at, on each of the saved chart's scales.
 */
export function misalignmentPx(saved: ChartView, live: ChartView): number {
  const gaps: number[] = [saved.canvas.width - live.canvas.width, saved.canvas.height - live.canvas.height];
  for (const side of ['left', 'top', 'right', 'bottom'] as const) gaps.push(saved.chartArea[side] - live.chartArea[side]);
  for (const [id, scale] of Object.entries(saved.scales)) {
    const liveScale = live.scales[id];
    if (!liveScale) return Infinity;
    for (const value of [liveScale.min, (liveScale.min + liveScale.max) / 2, liveScale.max]) {
      gaps.push(scale.getPixelForValue(value) - liveScale.getPixelForValue(value));
    }
  }
  return Math.max(...gaps.map(Math.abs));
}
