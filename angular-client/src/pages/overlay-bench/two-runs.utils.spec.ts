import { buildTwoRuns, RUN_TOPICS, SAVED_RUN_MS } from './two-runs.utils';

const LIVE_START = 1_700_086_400_000;
const PEDAL = 0;
const SPEED = 2;

describe('buildTwoRuns', () => {
  const clean = buildTwoRuns({ kind: 'clean', seed: 1, liveStart: LIVE_START, liveLaunchMs: 13_000 });
  const messy = buildTwoRuns({ kind: 'messy', seed: 1, liveStart: LIVE_START, liveLaunchMs: 13_000 });
  /** The first time a topic's samples pass `level` and stay past it for 200 ms. */
  const firstPast = (points: { x: number; y: number }[], level: number) =>
    points.find((point, i) => point.y > level && points.slice(i).every(({ x, y }) => x > point.x + 200 || y > level))!.x;
  const livePoints = (runs: typeof clean, topic: number, to = 20_000) =>
    runs.liveSamples(topic, LIVE_START, LIVE_START + to);

  it('gives the saved Run its own times, from another day, and every topic its own rate', () => {
    expect(clean.savedGraph.map(({ key }) => key)).toEqual(RUN_TOPICS.map(({ name }) => `${name} 0`));
    clean.savedGraph.forEach(({ times }, i) => {
      expect(times[0]).toBeLessThan(LIVE_START - 3_600_000);
      expect(times.length).toBeCloseTo(SAVED_RUN_MS / RUN_TOPICS[i].periodMs, -1);
    });
  });

  it('launches at the times it says it does, in both Runs', () => {
    const { times, values } = clean.savedGraph[PEDAL];
    const savedPoints = Array.from(times, (x, i) => ({ x, y: values[i] }));

    // The pedal is half way down 100 ms after the launch
    expect(firstPast(savedPoints, 50) - clean.launches.saved[0]).toBeCloseTo(100, -2);
    expect(firstPast(livePoints(clean, PEDAL), 50) - clean.launches.live[0]).toBeCloseTo(100, -2);
    expect(clean.launches.live[0]).toBe(LIVE_START + 13_000);
  });

  it('gives the same samples however the time is cut up, so a late timer changes nothing', () => {
    const whole = messy.liveSamples(SPEED, LIVE_START, LIVE_START + 5_000);
    const parts = [0, 1_111, 2_222, 5_000].flatMap((to, i, cuts) =>
      i ? messy.liveSamples(SPEED, LIVE_START + cuts[i - 1], LIVE_START + to) : []
    );
    expect(parts).toEqual(whole);
    // Some arrive after a later one
    expect(whole.some(({ x }, i) => i > 0 && x < whole[i - 1].x)).toBe(true);
  });

  it('makes a messy pair that launches several times, at another pace, with glitches and gaps in the data', () => {
    expect(messy.launches.saved.length).toBeGreaterThan(1);
    const times = livePoints(messy, PEDAL)
      .map(({ x }) => x)
      .sort((a, b) => a - b);
    const gaps = times.map((t, i) => (i ? t - times[i - 1] : 0));
    expect(Math.max(...gaps)).toBeGreaterThan(150);
    const beforeLaunch = livePoints(messy, PEDAL, 12_000);
    expect(Math.max(...beforeLaunch.map(({ y }) => y))).toBeGreaterThan(90);
  });

  it('has the driver blip the pedal before the launch in a false start', () => {
    const falseStart = buildTwoRuns({ kind: 'false-start', seed: 1, liveStart: LIVE_START, liveLaunchMs: 13_000 });
    expect(firstPast(livePoints(falseStart, PEDAL), 50)).toBeLessThan(LIVE_START + 10_000);
    expect(firstPast(livePoints(clean, PEDAL), 50)).toBeGreaterThan(LIVE_START + 13_000);
  });

  it('differs by seed', () => {
    const other = buildTwoRuns({ kind: 'clean', seed: 2, liveStart: LIVE_START, liveLaunchMs: 13_000 });
    expect(other.launches.saved[0]).not.toBe(clean.launches.saved[0]);
  });
});
