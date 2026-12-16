import { GraphData } from 'src/utils/types.utils';

/** The benchmark's live topics, each fed at 100 Hz. */
export const BENCH_TOPICS = Array.from({ length: 10 }, (_, i) => `Bench/T${i}`);
/** One sample per topic every 10 ms: 100 Hz. */
export const SAMPLE_PERIOD_MS = 10;
/** The saved graph's length: a typical Run. */
export const SAVED_DURATION_MS = 20 * 60 * 1000;
/** The saved graph's values run this far ahead of the live ones, so its lines differ. */
const SAVED_LEAD_MS = 1000;

/** Topic `i`'s value `t` ms after the start: a slow sine per topic, offset by topic, plus a fast ripple. */
export function benchValue(i: number, t: number): number {
  return 20 * i + 10 * Math.sin((2 * Math.PI * t) / ((5 + i) * 1000)) + 2 * Math.sin((2 * Math.PI * t) / 137);
}

/**
 * The saved graph: every topic at 100 Hz for 20 minutes from `startMs`, keyed as the graph keys a topic's first
 * value ("<topic> 0").
 */
export function buildSavedGraph(startMs: number): Map<string, GraphData[]> {
  const count = SAVED_DURATION_MS / SAMPLE_PERIOD_MS;
  return new Map(
    BENCH_TOPICS.map((topic, i) => [
      `${topic} 0`,
      Array.from({ length: count }, (_, k) => ({
        x: startMs + k * SAMPLE_PERIOD_MS,
        y: benchValue(i, k * SAMPLE_PERIOD_MS + SAVED_LEAD_MS)
      }))
    ])
  );
}

/**
 * How many samples a feed that started at `startMs` and has sent `sent` owes at `now`: one per period from the start,
 * so a tick a busy main thread delays catches up and the feed keeps 100 Hz.
 */
export function samplesDue(startMs: number, sent: number, now: number): number {
  return Math.max(0, Math.floor((now - startMs) / SAMPLE_PERIOD_MS) + 1 - sent);
}

/**
 * The zoom plugin's amount for a magnification: chart.zoom(amount) scales the range by 2 - amount (so amount 2 would
 * zoom to the minimum range), and magnifying `factor` times scales it by 1 / factor.
 */
export function pluginZoomAmount(factor: number): number {
  return 2 - 1 / factor;
}
