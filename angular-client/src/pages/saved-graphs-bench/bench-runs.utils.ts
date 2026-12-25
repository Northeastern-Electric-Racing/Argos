import { GraphLine } from 'src/pages/graph-page/saved-graphs/graph-file.utils';
import { SavedGraphJson } from 'src/pages/graph-page/saved-graphs/graph-snapshot.utils';
import { timeIndex } from 'src/utils/array.utils';
import { GraphData } from 'src/utils/types.utils';
import {
  BENCH_PERIOD_MS,
  BENCH_TOPICS,
  benchTopic,
  benchValue,
  SAVED_DURATION_MS
} from 'src/pages/overlay-bench/overlay-bench.utils';

/** Run n's start: a day after the last one, so that lining Runs up is needed to compare them. */
export const benchRunStart = (run: number) => new Date(2026, 9, 1 + run, 14, 5 * run).getTime();

/** A 32-bit float as scylla-server's JSON writes it: the shortest decimal that reads back as the same float. */
export function asServerSends(value: number): number {
  const float = Math.fround(value);
  for (let digits = 6; digits < 9; digits++) {
    const short = Number(float.toPrecision(digits));
    if (Math.fround(short) === float) return short;
  }
  return Number(float.toPrecision(9));
}

/** Repeatable random numbers in [0, 1), so that a saved graph can be checked against the Run it came from. */
function randoms(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
}

/** Decimal places the topics report: most as scaled CAN whole numbers, every third with a float's full noise. */
const DECIMALS = [1, 2, undefined, 4, 1, undefined, 2, 3, undefined, 1];

/**
 * One topic of a synthetic Run: 20 minutes at 100 Hz with a clock that jitters by a millisecond or two, following the
 * live lines' curves a little off, with sensor noise and a spike every few seconds.
 */
export function benchRunLine(run: number, topic: number): GraphLine {
  const start = benchRunStart(run);
  const count = SAVED_DURATION_MS / BENCH_PERIOD_MS;
  const random = randoms(1 + run * 1_000 + topic);
  const times = new Float64Array(count);
  const values = new Float64Array(count);
  const decimals = DECIMALS[topic % DECIMALS.length];
  const scale = 10 ** (decimals ?? 0);
  for (let k = 0; k < count; k++) {
    times[k] = start + k * BENCH_PERIOD_MS + (k === 0 ? 0 : Math.floor(3 * random()));
    const spike = random() < 0.002 ? 6 * random() : 0;
    const value = benchValue(topic, k * BENCH_PERIOD_MS + run * 1_700) + (random() - 0.5) + spike;
    values[k] = decimals === undefined ? asServerSends(value) : Math.round(value * scale) / scale;
  }
  return { topic: benchTopic(topic), unit: 'V', index: 0, times, values };
}

/** Run n's graph: BENCH_TOPICS lines, 1.2M points. */
export const benchRun = (run: number): GraphLine[] => Array.from({ length: BENCH_TOPICS }, (_, i) => benchRunLine(run, i));

export const benchRunName = (run: number) => `Run ${run + 1}`;

/** A Run as #861's branch saves it. */
export const runAsJson = (run: number, lines: readonly GraphLine[]): SavedGraphJson => ({
  name: benchRunName(run),
  savedAt: benchRunStart(run) + SAVED_DURATION_MS,
  graph: {
    version: 1,
    source: `Run #${run + 1}`,
    series: lines.map(({ topic, unit, times, values }) => ({
      topic,
      unit,
      lines: [Array.from(times, (time, i): [number, number] => [time, values[i]])]
    }))
  }
});

/** Counts the samples a Run had in [min, max] that the points shown for it miss or have wrong, and any extra points. */
export function checkPoints(
  { times, values }: Pick<GraphLine, 'times' | 'values'>,
  points: readonly GraphData[],
  { min, max }: { min: number; max: number }
): { compared: number; wrong: number } {
  const from = timeIndex(times, min);
  const compared = timeIndex(times, max, true) - from;
  let wrong = Math.abs(points.length - compared);
  points.slice(0, compared).forEach(({ x, y }, i) => {
    if (x !== times[from + i] || y !== values[from + i]) wrong++;
  });
  return { compared, wrong };
}
