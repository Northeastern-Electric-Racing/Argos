import {
  BENCH_TOPICS,
  benchTopicName,
  benchValue,
  buildSavedSeries,
  dueTicks,
  SAVED_DURATION_MS,
  zoomAmount
} from './overlay-bench.utils';

describe('overlay bench utils', () => {
  it('names ten topics Bench/T0..Bench/T9', () => {
    expect(Array.from({ length: BENCH_TOPICS }, (_, i) => benchTopicName(i))).toEqual([
      'Bench/T0',
      'Bench/T1',
      'Bench/T2',
      'Bench/T3',
      'Bench/T4',
      'Bench/T5',
      'Bench/T6',
      'Bench/T7',
      'Bench/T8',
      'Bench/T9'
    ]);
  });

  it("gives topic i at time t the brief's value: 20i + 10 sin(2 pi t / ((5 + i) s)) + 2 sin(2 pi t / 137 ms)", () => {
    expect(benchValue(0, 0)).toBe(0);
    expect(benchValue(3, 0)).toBe(60);
    // A quarter of topic 1's 6 s period
    expect(benchValue(1, 1_500)).toBeCloseTo(20 + 10 + 2 * Math.sin((2 * Math.PI * 1_500) / 137), 10);
  });

  it('builds 20 minutes of every topic at 100 Hz from the start, valued 1 s ahead of the live lines', () => {
    const start = 1_700_000_000_000;
    const series = buildSavedSeries(start);

    expect(series.map((s) => s.key)).toEqual(Array.from({ length: BENCH_TOPICS }, (_, i) => `Bench/T${i} 0`));
    expect(series.every((s) => s.x.length === 120_000 && s.y.length === 120_000)).toBe(true);
    const [, t1] = series;
    expect([t1.x[0], t1.x[1], t1.x.at(-1)]).toEqual([start, start + 10, start + SAVED_DURATION_MS - 10]);
    expect(t1.y[5]).toBeCloseTo(benchValue(1, 50 + 1_000), 4);
  });

  it('counts the 10 ms ticks due since the start, so a late timer catches up', () => {
    expect(dueTicks(1_000, 1_000)).toBe(0);
    expect(dueTicks(1_000, 1_009)).toBe(0);
    expect(dueTicks(1_000, 1_035)).toBe(3);
  });

  it("turns a magnification into the zoom plugin's amount (2 halves the visible range)", () => {
    // The plugin scales the range by (2 - amount)
    expect(2 - zoomAmount(2)).toBe(0.5);
    expect(2 - zoomAmount(4)).toBe(0.25);
  });
});
