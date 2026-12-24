import { BENCH_PERIOD_MS } from './overlay-bench.utils';
import { buildRunPair, RunPair, RUN_TOPICS, RunKind } from './two-runs.utils';

const START = 1_700_000_000_000;
const PLOTTED_MS = 120_000;
const THROTTLE = RUN_TOPICS.indexOf('Run/Throttle');

type Sample = { ms: number; value: number };

/** What the live Run plotted of a topic in PLOTTED_MS, without what it dropped. */
const liveSamples = ({ liveValue }: RunPair, topic: number): Sample[] =>
  Array.from({ length: PLOTTED_MS / BENCH_PERIOD_MS }, (_, k) => k * BENCH_PERIOD_MS).flatMap((ms) => {
    const value = liveValue(topic, ms);
    return value === null ? [] : [{ ms, value }];
  });

/** The same span of the saved Run. */
const savedSamples = ({ saved }: RunPair, topic: number): Sample[] =>
  Array.from(saved[topic].times, (time, k) => ({ ms: time - START, value: saved[topic].values[k] })).filter(
    ({ ms }) => ms < PLOTTED_MS
  );

/** When a throttle is opened past half for good: for the next 300 samples, so not a blip or a bad one. */
function launchAt(samples: Sample[]): number {
  const values = samples.map(({ value }) => value);
  const half = (Math.min(...values) + Math.max(...values)) / 2;
  return samples.find(({ value }, k) => {
    return value > half && values.slice(k, k + 300).filter((v) => v > half).length > 270;
  })!.ms;
}

describe('buildRunPair', () => {
  const kinds: RunKind[] = ['clean', 'messy'];

  it('starts the saved Run where live plotting starts, though its car launched at another time', () => {
    for (const kind of kinds) {
      for (const seed of [1, 2, 3]) {
        const pair = buildRunPair(kind, seed, START);

        expect(pair.saved[THROTTLE].times[0]).toBe(START);
        expect(Math.abs(pair.trueShiftMs)).toBeGreaterThan(5_000);
        const savedLaunch = launchAt(savedSamples(pair, THROTTLE));
        const liveLaunch = launchAt(liveSamples(pair, THROTTLE));
        // Half open is reached within 0.1 s; a dropout over a launch can hide up to 1.5 s of it
        expect(Math.abs(liveLaunch - savedLaunch - pair.trueShiftMs)).toBeLessThan(kind === 'clean' ? 50 : 1_600);
      }
    }
  });

  it('is the same pair again for the same seed, and another for another', () => {
    const [a, b, c] = [1, 1, 2].map((seed) => buildRunPair('messy', seed, START));

    expect(b.trueShiftMs).toBe(a.trueShiftMs);
    expect(liveSamples(b, 0)).toEqual(liveSamples(a, 0));
    expect(c.trueShiftMs).not.toBe(a.trueShiftMs);
  });

  it('has dropouts only in the messy pair', () => {
    const dropped = (kind: RunKind) =>
      PLOTTED_MS / BENCH_PERIOD_MS - liveSamples(buildRunPair(kind, 1, START), THROTTLE).length;

    expect(dropped('clean')).toBe(0);
    expect(dropped('messy')).toBeGreaterThan(50);
  });
});
