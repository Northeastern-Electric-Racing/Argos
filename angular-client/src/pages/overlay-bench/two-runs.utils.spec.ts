import { buildTwoRuns, BACKFILL_MS, RUN_DURATION_MS, TwoRuns } from './two-runs.utils';

const START = 1_700_000_000_000;

/** When a line first rises past 15 for good: the car's launch, in ms after START. */
function launchOf(times: ArrayLike<number>, valueAt: (i: number) => number): number {
  let from = -1;
  for (let i = 0; i < times.length; i++) {
    if (valueAt(i) <= 15) from = -1;
    else if (from < 0) from = i;
    else if (times[i] - times[from] > 3_000) return times[from] - START;
  }
  return NaN;
}

const savedLaunch = ({ saved }: TwoRuns) => launchOf(saved[0].times, (i) => saved[0].values[i]);
function liveLaunch({ live }: TwoRuns): number {
  const times = Float64Array.from({ length: BACKFILL_MS / 10 }, (_, i) => START + i * 10);
  return launchOf(times, (i) => live(0, times[i]));
}

describe('buildTwoRuns', () => {
  const seeds = [1, 2, 3, 4, 5, 6];

  it('starts the saved graph where live plotting starts, though the two cars launch at different times', () => {
    for (const seed of seeds) {
      const runs = buildTwoRuns('clean', seed, START);

      expect(runs.saved[0].times[0]).toBe(START);
      expect(runs.saved[0].times.at(-1)! - START).toBeLessThanOrEqual(RUN_DURATION_MS);
      expect(Math.abs(runs.gapMs)).toBeGreaterThan(2_000);
      expect(liveLaunch(runs) - savedLaunch(runs)).toBeGreaterThan(runs.gapMs - 60);
      expect(liveLaunch(runs) - savedLaunch(runs)).toBeLessThan(runs.gapMs + 60);
    }
  });

  it('gives the same Runs for a seed, and gaps both ways across seeds', () => {
    expect(buildTwoRuns('clean', 3, START).gapMs).toBe(buildTwoRuns('clean', 3, START).gapMs);
    const gaps = seeds.map((seed) => buildTwoRuns('clean', seed, START).gapMs);
    expect(gaps.some((gap) => gap > 0) && gaps.some((gap) => gap < 0)).toBe(true);
  });

  it('plots both launches from the start, so there is something to line up at once', () => {
    for (const seed of seeds) expect(liveLaunch(buildTwoRuns('clean', seed, START))).toBeLessThan(BACKFILL_MS - 5_000);
  });

  it('has clean Runs match everywhere once slid by the gap, but for noise', () => {
    const { saved, live, gapMs } = buildTwoRuns('clean', 1, START);
    const [{ times, values }] = saved;
    for (let i = 0; i < times.length; i += 500) expect(Math.abs(live(0, times[i] + gapMs) - values[i])).toBeLessThan(3);
  });

  it('has messy Runs that differ but for the moment of launch: another pace, a false start, lost data and topics', () => {
    const runs = buildTwoRuns('messy', 1, START);
    const [{ times, values, key }] = runs.saved;
    const furthest = times.reduce((most, t, i) => Math.max(most, Math.abs(runs.live(0, t + runs.gapMs) - values[i])), 0);
    const longestGap = times.reduce((most, t, i) => Math.max(most, i ? t - times[i - 1] : 0), 0);

    expect(furthest).toBeGreaterThan(15);
    expect(longestGap).toBeGreaterThan(2_000);
    // Up past 8 well before the launch
    expect(values[times.findIndex((t) => t - START > savedLaunch(runs) - 7_000)]).toBeGreaterThan(5);
    expect(key).toBe(`${runs.topics[0]} 0`);
    const savedKeys = runs.saved.map((series) => series.key);
    expect(savedKeys).not.toContain(`${runs.topics[2]} 0`);
  });

  it('keeps every saved series in time order', () => {
    for (const { times } of buildTwoRuns('messy', 2, START).saved) {
      expect(times.every((t, i) => i === 0 || t > times[i - 1])).toBe(true);
    }
  });
});
