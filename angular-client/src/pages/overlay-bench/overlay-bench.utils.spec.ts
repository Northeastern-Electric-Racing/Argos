import {
  benchValue,
  buildSavedGraph,
  dueTimes,
  LAPS_DATA,
  misalignmentPx,
  BENCH_TOPICS,
  SAVED_DURATION_MS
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
  const { series: saved } = buildSavedGraph(start);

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

describe('buildSavedGraph, for several Runs', () => {
  const start = 1_700_000_000_000;

  it('draws every Run over the same topics and times, each with its own values, id and name', () => {
    const runs = Array.from({ length: 5 }, (_, run) => buildSavedGraph(start, run, 2));

    expect(new Set(runs.map(({ id }) => id)).size).toBe(5);
    expect(new Set(runs.map(({ name }) => name)).size).toBe(5);
    for (const { series } of runs) {
      expect(series.map(({ key }) => key)).toEqual(['Bench/T0 0', 'Bench/T1 0']);
      expect(series[0].times).toEqual(runs[0].series[0].times);
    }
    expect(new Set(runs.map(({ series }) => series[0].values[500])).size).toBe(5);
  });
});

describe('LAPS_DATA', () => {
  it('has Runs close to each other and to the live one, but never the same', () => {
    const start = 1_700_000_000_000;
    const runs = Array.from({ length: 5 }, (_, run) => buildSavedGraph(start, run, 2, LAPS_DATA).series[0]);
    const [{ times }] = runs;
    expect(times.at(-1)! - start).toBeLessThan(LAPS_DATA.durationMs);

    const at = 9_000; // 90 s in
    const values = [...runs.map((series) => series.values[at]), LAPS_DATA.live(0, times[at], start)];
    expect(new Set(values).size).toBe(6);
    expect(Math.max(...values) - Math.min(...values)).toBeLessThan(40);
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
