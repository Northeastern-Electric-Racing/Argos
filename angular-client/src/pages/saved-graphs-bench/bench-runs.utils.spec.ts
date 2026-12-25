import { asServerSends, benchRunLine, checkPoints } from './bench-runs.utils';

describe('bench Runs', () => {
  it('are the same every time, so what is read back can be checked, and differ from each other', () => {
    const line = benchRunLine(1, 2);

    expect(line.times.length).toBe(120_000);
    expect(benchRunLine(1, 2)).toEqual(line);
    expect(benchRunLine(2, 2).values.slice(0, 10)).not.toEqual(line.values.slice(0, 10));
    expect(line.times.every((time, i) => i === 0 || time > line.times[i - 1])).toBe(true);
  });

  it('writes a 32-bit float as the shortest decimal that names it', () => {
    expect(asServerSends(Math.fround(12.3))).toBe(12.3);
    const noisy = asServerSends(Math.PI);
    expect(Math.fround(noisy)).toBe(Math.fround(Math.PI));
    expect(String(noisy).length).toBeLessThanOrEqual(9);
  });
});

describe('checkPoints', () => {
  const run = { times: Float64Array.from([0, 10, 20, 30]), values: Float64Array.from([1, 2, 3, 4]) };
  const view = { min: 5, max: 25 };

  it('finds nothing wrong with every sample in view as saved', () => {
    const points = [
      { x: 10, y: 2 },
      { x: 20, y: 3 }
    ];

    expect(checkPoints(run, points, view)).toEqual({ compared: 2, wrong: 0 });
  });

  it('counts a missing, a changed and an extra point', () => {
    expect(checkPoints(run, [{ x: 10, y: 2 }], view).wrong).toBe(1);
    expect(
      checkPoints(
        run,
        [
          { x: 10, y: 2 },
          { x: 20, y: 3.1 }
        ],
        view
      ).wrong
    ).toBe(1);
    expect(
      checkPoints(
        run,
        [
          { x: 10, y: 2 },
          { x: 20, y: 3 },
          { x: 21, y: 3 }
        ],
        view
      ).wrong
    ).toBe(1);
  });
});
