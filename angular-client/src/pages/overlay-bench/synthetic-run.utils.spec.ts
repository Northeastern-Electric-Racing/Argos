import { asSent, SYNTHETIC_TOPICS, syntheticRun } from './synthetic-run.utils';

describe('asSent', () => {
  it('is the shortest decimal a Float4 is written as, not the float itself', () => {
    expect(asSent(0.1 + 1e-10)).toBe(0.1);
    expect(asSent(16777216)).toBe(16777216);
    expect(asSent(1 / 3)).toBe(0.33333334);
    expect(asSent(-0.5)).toBe(-0.5);
  });
});

describe('syntheticRun', () => {
  it('samples every topic at 100 Hz on its own clock, in whole milliseconds and in order', () => {
    const lines = syntheticRun(1, 2000);
    const times = lines.map((line) => line.times);

    expect(lines.map(({ topic }) => topic)).toEqual(SYNTHETIC_TOPICS.map(({ topic }) => topic));
    for (const line of times) {
      expect(line.length).toBe(200);
      expect(line.every((time, i) => Number.isInteger(time) && (i === 0 || time >= line[i - 1]))).toBe(true);
    }
    expect(times[0]).not.toEqual(times[1]);
  });

  it('gives the values scylla-server would send, the same each time, and different ones for another Run', () => {
    const [run, again, other] = [syntheticRun(1, 2000), syntheticRun(1, 2000), syntheticRun(2, 2000)];

    expect(run).toEqual(again);
    run.forEach(({ values }, i) => {
      expect(values).not.toEqual(other[i].values);
      expect(values.every((value) => asSent(value) === value)).toBe(true);
    });
  });
});
