import {
  benchValue,
  buildSavedGraph,
  dueTimes,
  misalignmentPx,
  BENCH_TOPICS,
  buildUnevenGraph,
  SAVED_DURATION_MS,
  UNEVEN_DURATION_MS,
  UNEVEN_TOPICS,
  unevenSample
} from './overlay-bench.utils';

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

describe('the uneven bench', () => {
  const start = 1_700_000_000_000;
  const saved = buildUnevenGraph(start);
  const intervals = (key: string) => {
    const { times } = saved.find((series) => series.key === `${key} 0`)!;
    return Array.from(times.subarray(1), (t, i) => t - times[i]);
  };

  it('saves each topic at its own rate, off the live clock, so samples rarely line up', () => {
    expect(new Set(intervals('Bench/Fast'))).toEqual(new Set([10]));
    expect(new Set(intervals('Bench/Slow'))).toEqual(new Set([500]));
    for (const { times } of saved) {
      expect((times[0] - start) % 10).not.toBe(0);
      expect(times.at(-1)! - start).toBeLessThanOrEqual(UNEVEN_DURATION_MS);
    }
  });

  it('has gaps in either graph, and topics only one of them has', () => {
    expect(Math.max(...intervals('Bench/SavedGaps'))).toBeGreaterThan(3_000);
    const liveGaps = UNEVEN_TOPICS.find(({ label }) => label === 'Bench/LiveGaps')!;
    expect(unevenSample(liveGaps, 5_000)).toBeDefined();
    expect(unevenSample(liveGaps, 8_000)).toBeUndefined();
    const keys = saved.map(({ key }) => key);
    expect(keys).not.toContain('Bench/LiveOnly 0');
    expect(keys).toContain('Bench/SavedOnly 0');
    expect(UNEVEN_TOPICS.find(({ label }) => label === 'Bench/SavedOnly')!.livePeriodMs).toBeUndefined();
  });

  it('samples a live topic only when it is due', () => {
    const slowest = UNEVEN_TOPICS.find(({ livePeriodMs }) => livePeriodMs === 1_000)!;
    expect(unevenSample(slowest, 2_000)).toBeDefined();
    expect(unevenSample(slowest, 2_010)).toBeUndefined();
  });
});

describe('misalignmentPx', () => {
  const linear = (min: number, max: number, start: number, end: number) => ({
    min,
    max,
    getPixelForValue: (value: number) => start + ((value - min) / (max - min)) * (end - start)
  });
  const view = (left = 40, yMin = -10) => ({
    chartArea: { left, top: 10, right: 500, bottom: 250 },
    canvas: { width: 540, height: 300 },
    scales: { x: linear(0, 1000, left, 500), y: linear(yMin, 10, 250, 10) }
  });

  it('is 0 for two charts drawing every value on the same pixel', () => {
    expect(misalignmentPx(view(), view())).toBe(0);
  });

  it('is the largest gap, in CSS pixels, between where the two charts draw the same value', () => {
    // A plot 1.5 px narrower moves its left edge, and the x values near it, by 1.5 px
    expect(misalignmentPx(view(41.5), view())).toBeCloseTo(1.5, 9);
    // A y range from -20 instead of -10: the saved chart draws the live axis' bottom, -10, at 170 px rather than 250 px
    expect(misalignmentPx(view(40, -20), view())).toBeCloseTo(80, 9);
  });

  it("counts a difference in the canvases' sizes", () => {
    const saved = { ...view(), canvas: { width: 538, height: 300 } };
    expect(misalignmentPx(saved, view())).toBe(2);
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
