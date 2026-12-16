import { benchValue, buildSavedGraph, dueTimes, BENCH_TOPICS, SAVED_DURATION_MS } from './overlay-bench.utils';

describe('benchValue', () => {
  it('follows the shared harness formula', () => {
    expect(benchValue(0, 0)).toBe(0);
    const t = 1_250;
    const expected = 20 * 3 + 10 * Math.sin((2 * Math.PI * t) / 8_000) + 2 * Math.sin((2 * Math.PI * t) / 137);
    expect(benchValue(3, t)).toBeCloseTo(expected, 12);
  });
});

describe('buildSavedGraph', () => {
  const start = 1_700_000_000_000;
  const saved = buildSavedGraph(start);

  it('has one series per bench topic, keyed as the graph keys live series', () => {
    expect(saved.length).toBe(BENCH_TOPICS);
    expect(saved.map(({ key }) => key)).toEqual(Array.from({ length: 10 }, (_, i) => `Bench/T${i} 0`));
  });

  it('covers 20 minutes at 100 Hz from the moment live plotting starts', () => {
    const [{ times }] = saved;
    expect(times.length).toBe(120_000);
    expect(times[0]).toBe(start);
    expect(times[1] - times[0]).toBe(10);
    expect(times.at(-1)).toBe(start + SAVED_DURATION_MS - 10);
  });

  it('is shifted 1 s from the live lines, so the two differ', () => {
    const { times, values } = saved.at(4)!;
    expect(values[500]).toBeCloseTo(benchValue(4, times[500] + 1_000), 12);
  });
});

describe('dueTimes', () => {
  it('gives every 10 ms sample time up to now, so a late timer catches up instead of dropping samples', () => {
    expect(dueTimes(1_000, 1_035)).toEqual([1_000, 1_010, 1_020, 1_030]);
  });

  it('gives nothing before the next sample is due', () => {
    expect(dueTimes(1_000, 999)).toEqual([]);
  });
});
