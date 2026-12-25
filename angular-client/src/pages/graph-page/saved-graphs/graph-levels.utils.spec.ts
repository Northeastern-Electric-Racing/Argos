import { buildLevels, CHUNK_POINTS, chunkStarts, coarser, toPoints } from './graph-levels.utils';

const points = (...pairs: [number, number][]) => toPoints(pairs.map(([x, y]) => ({ x, y })));
const pairs = ({ times, values }: { times: Float64Array; values: Float64Array }) =>
  Array.from(times, (t, i): [number, number] => [t, values[i]]);

describe('toPoints', () => {
  it('keeps every time and value exactly, down to the last bit', () => {
    const awkward: [number, number][] = [
      [1_766_600_000_000.123, 0.1 + 0.2],
      [1_766_600_000_001, -0],
      [1_766_600_000_002, Number.MIN_VALUE],
      [1_766_600_000_003, NaN],
      [1_766_600_000_004, 52.371841]
    ];

    const { times, values } = points(...awkward);

    awkward.forEach(([t, v], i) => {
      expect(Object.is(times[i], t)).toBe(true);
      expect(Object.is(values[i], v)).toBe(true);
    });
  });

  it('puts points saved out of order in time order, as the graph draws them, keeping equal times as they were', () => {
    expect(pairs(points([3, 1], [1, 2], [2, 3], [1, 4]))).toEqual([
      [1, 2],
      [1, 4],
      [2, 3],
      [3, 1]
    ]);
  });
});

describe('coarser', () => {
  it('keeps the lowest and highest of every eight points, in time order', () => {
    const run = points(...[5, 9, 1, 5, 5, 5, 5, 5, 6, 6, 6, 2, 6, 6, 8, 6].map((v, t): [number, number] => [t, v]));

    // 0 and 15 are the line's own ends, kept so that it starts and stops where it was saved
    expect(pairs(coarser(run))).toEqual([
      [0, 5],
      [1, 9],
      [2, 1],
      [11, 2],
      [14, 8],
      [15, 6]
    ]);
  });

  it('takes one point from eight equal ones', () => {
    const flat = points(...Array.from({ length: 24 }, (_, t): [number, number] => [t, 7]));

    expect(coarser(flat).times.length).toBeLessThanOrEqual(5);
  });

  it('looks past values that are not numbers, which would hide the real extremes', () => {
    const run = points([0, 1], [1, NaN], [2, 9], [3, NaN], [4, -4], [5, 1], [6, 1], [7, 1]);

    expect(pairs(coarser(run))).toEqual([
      [0, 1],
      [2, 9],
      [4, -4],
      [7, 1]
    ]);
  });
});

describe('buildLevels', () => {
  const noisy = toPoints(
    Array.from({ length: 120_000 }, (_, i) => ({ x: i * 10, y: Math.sin(i) * 100 + (i === 61_234 ? 5_000 : 0) }))
  );

  it('starts with the saved points themselves and ends small enough to stay in memory', () => {
    const levels = buildLevels(noisy);

    expect(levels[0]).toBe(noisy);
    expect(levels.length).toBeGreaterThan(1);
    expect(levels.at(-1)!.times.length).toBeLessThanOrEqual(CHUNK_POINTS);
  });

  it('adds about a third to the points stored', () => {
    const extra = buildLevels(noisy)
      .slice(1)
      .reduce((sum, { times }) => sum + times.length, 0);

    expect(extra / noisy.times.length).toBeLessThan(0.34);
  });

  it('shows a one-point spike at every level, at its own time and value', () => {
    for (const level of buildLevels(noisy)) {
      const i = level.values.indexOf(noisy.values[61_234]);
      expect(i).toBeGreaterThanOrEqual(0);
      expect(level.times[i]).toBe(noisy.times[61_234]);
    }
  });

  it('only holds saved points, never an average or a made-up one', () => {
    const saved = new Map(pairs(noisy));

    for (const [t, v] of pairs(buildLevels(noisy).at(-1)!)) expect(saved.get(t)).toBe(v);
  });

  it('is the saved points alone when they already fit in memory', () => {
    expect(buildLevels(points([0, 1], [1, 2])).length).toBe(1);
    expect(buildLevels(points()).length).toBe(1);
  });
});

describe('chunkStarts', () => {
  it('is the first time of each chunk of points', () => {
    const { times } = points(...Array.from({ length: CHUNK_POINTS + 5 }, (_, t): [number, number] => [t * 2, 0]));

    expect(Array.from(chunkStarts(times))).toEqual([0, CHUNK_POINTS * 2]);
  });
});
