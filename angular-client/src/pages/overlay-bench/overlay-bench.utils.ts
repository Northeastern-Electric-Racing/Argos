// Synthetic data for the graph-overlay benchmark page (#842's spikes): ten topics at 100 Hz live, under a saved graph
// of the same topics over 20 minutes.
import { SavedSeries } from 'src/pages/graph-page/graph/saved-layer/saved-layer.protocol';

export const BENCH_TOPICS = 10;
/** 100 Hz. */
export const BENCH_PERIOD_MS = 10;
export const SAVED_DURATION_MS = 20 * 60 * 1000;
/** The saved graph runs this far ahead of the live lines, so the two differ. */
const SAVED_LEAD_MS = 1000;

export const benchTopicName = (topic: number) => `Bench/T${topic}`;

/** Topic `topic`'s value `t` ms after the start: a slow sine per topic, 20 apart, with a fast ripple on top. */
export function benchValue(topic: number, t: number): number {
  return 20 * topic + 10 * Math.sin((2 * Math.PI * t) / ((5 + topic) * 1000)) + 2 * Math.sin((2 * Math.PI * t) / 137);
}

/** Every topic's saved series from `start`, keyed like the graph's live series of the topic's one value. */
export function buildSavedSeries(start: number): SavedSeries[] {
  const count = SAVED_DURATION_MS / BENCH_PERIOD_MS;
  return Array.from({ length: BENCH_TOPICS }, (_, topic) => {
    const x = new Float64Array(count);
    const y = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      x[i] = start + i * BENCH_PERIOD_MS;
      y[i] = benchValue(topic, i * BENCH_PERIOD_MS + SAVED_LEAD_MS);
    }
    return { key: `${benchTopicName(topic)} 0`, x, y };
  });
}

/** How many ticks of the live feed are due by `now`, so a late timer sends the ones it missed. */
export function dueTicks(start: number, now: number): number {
  return Math.floor((now - start) / BENCH_PERIOD_MS);
}

/**
 * The zoom plugin's amount for a magnification. The plugin scales the visible range by (2 - amount), so chart.zoom(2)
 * would collapse it to the minimum range; 2x magnification is an amount of 1.5.
 */
export function zoomAmount(magnification: number): number {
  return 2 - 1 / magnification;
}
