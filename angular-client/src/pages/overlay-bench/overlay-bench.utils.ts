import { SavedGraph, toSavedGraph } from 'src/pages/graph-page/graph/saved-layer.utils';

/** The overlay benchmark's synthetic topics (#1090-#1093 share them, so their numbers compare). */
export const BENCH_TOPICS = Array.from({ length: 10 }, (_, i) => `Bench/T${i}`);

/** Live and saved rate: one value per topic every 10 ms. */
export const SAMPLE_PERIOD_MS = 10;
/** The saved graph's length, which is also the x-axis' span. */
export const SAVED_WINDOW_MS = 20 * 60 * 1000;
export const SAVED_POINTS = SAVED_WINDOW_MS / SAMPLE_PERIOD_MS;
/** The saved graph's values run this far ahead of the live ones, so its lines differ from theirs. */
const SAVED_SHIFT_MS = 1000;

/** Topic i's value t ms after live plotting starts. */
export function benchValue(i: number, t: number): number {
  return 20 * i + 10 * Math.sin((2 * Math.PI * t) / ((5 + i) * 1000)) + 2 * Math.sin((2 * Math.PI * t) / 137);
}

/** The saved graph: every topic for SAVED_WINDOW_MS at 100 Hz, its first point at `start`. */
export function buildBenchSavedGraph(start: number): SavedGraph {
  return toSavedGraph(
    BENCH_TOPICS.map((topic, i) => ({
      label: `${topic} 0`,
      data: Array.from({ length: SAVED_POINTS }, (_, k) => {
        const t = k * SAMPLE_PERIOD_MS;
        return { x: start + t, y: benchValue(i, t + SAVED_SHIFT_MS) };
      })
    }))
  );
}
