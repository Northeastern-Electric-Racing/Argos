import { buildSavedRun, LAUNCH_RUNS, LAUNCH_TOPICS, launchPairOf, launchValue, runOffsetMs } from './launch-runs.utils';

const SPEED = 0;

describe('launch runs', () => {
  it.each(Object.keys(LAUNCH_RUNS))('has the car still until its launch, then moving, in both %s Runs', (name) => {
    const { saved, live } = launchPairOf(name)!;
    for (const run of [saved, live]) {
      const speed = (t: number) => launchValue(SPEED, t, { ...run, noise: 0 })!;
      expect(speed(run.launchMs - 10)).toBe(speed(0));
      expect(speed(run.launchMs + 3_000)).toBeGreaterThan(speed(0) + 5);
    }
  });

  it('launches the live car at another moment than the saved one, later in one pair and earlier in the other', () => {
    expect(runOffsetMs(LAUNCH_RUNS['launch'])).toBeGreaterThan(1_000);
    expect(runOffsetMs(LAUNCH_RUNS['messy'])).toBeLessThan(-1_000);
  });

  it('knows no other pairs', () => {
    expect(launchPairOf('toString')).toBeUndefined();
    expect(launchPairOf(null)).toBeUndefined();
  });

  it('leaves a gap where a Run dropped out', () => {
    const { saved } = LAUNCH_RUNS['messy'];
    const { from, to } = saved.dropout!;

    expect(launchValue(SPEED, from - 10, saved)).toBeDefined();
    expect(launchValue(SPEED, from, saved)).toBeUndefined();
    expect(launchValue(SPEED, to, saved)).toBeDefined();
  });

  it('gives the same noise every time, so a Run looks the same on every load', () => {
    const { live } = LAUNCH_RUNS['messy'];
    expect(launchValue(3, 5_000, live)).toBe(launchValue(3, 5_000, live));
  });

  it('builds the saved Run as every topic from the moment live plotting starts, less its dropout', () => {
    const start = 1_700_000_000_000;
    const { saved } = LAUNCH_RUNS['messy'];
    const run = buildSavedRun(start, saved, 60_000);

    expect(run.map(({ key }) => key)).toEqual(LAUNCH_TOPICS.map((topic) => `${topic} 0`));
    const [{ times, values }] = run;
    expect(times[0]).toBe(start);
    expect(times.length).toBe(values.length);
    expect(times.length).toBe((60_000 - (saved.dropout!.to - saved.dropout!.from)) / 10);
    expect(times.every((t, i) => i === 0 || t > times[i - 1])).toBe(true);
  });
});
