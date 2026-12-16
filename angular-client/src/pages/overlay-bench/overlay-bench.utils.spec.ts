import {
  BENCH_TOPICS,
  benchValue,
  buildSavedGraph,
  pluginZoomAmount,
  SAVED_DURATION_MS,
  samplesDue
} from './overlay-bench.utils';

describe('overlay-bench utils', () => {
  it('names ten topics Bench/T0 to Bench/T9', () => {
    expect(BENCH_TOPICS).toEqual(Array.from({ length: 10 }, (_, i) => `Bench/T${i}`));
  });

  it('gives topic i at t ms 20i + 10 sin(2 pi t / ((5 + i) s)) + 2 sin(2 pi t / 137 ms)', () => {
    expect(benchValue(0, 0)).toBe(0);
    expect(benchValue(3, 0)).toBe(60);
    // A quarter of topic 0's 5 s period, and of topic 1's 6 s period
    expect(benchValue(0, 1250)).toBeCloseTo(10 + 2 * Math.sin((2 * Math.PI * 1250) / 137), 10);
    expect(benchValue(1, 1500)).toBeCloseTo(20 + 10 + 2 * Math.sin((2 * Math.PI * 1500) / 137), 10);
  });

  describe('buildSavedGraph', () => {
    const start = 1_800_000_000_000;
    const saved = buildSavedGraph(start);

    it("keys each topic's line as the graph keys a topic's first value", () => {
      expect(Array.from(saved.keys())).toEqual(BENCH_TOPICS.map((topic) => `${topic} 0`));
    });

    it('holds 20 minutes at 100 Hz per topic, its first point at the start', () => {
      const line = saved.get('Bench/T4 0')!;
      expect(SAVED_DURATION_MS).toBe(20 * 60 * 1000);
      expect(line.length).toBe(120_000);
      expect(line[0].x).toBe(start);
      expect(line[1].x).toBe(start + 10);
      expect(line.at(-1)!.x).toBe(start + SAVED_DURATION_MS - 10);
    });

    it('takes its values a second ahead of the live ones, so the lines differ', () => {
      const line = saved.get('Bench/T2 0')!;
      expect(line[0].y).toBe(benchValue(2, 1000));
      expect(line[150].y).toBe(benchValue(2, 2500));
    });
  });

  describe('samplesDue', () => {
    const start = 1_000_000;

    it('sends the first sample at the start, then one per 10 ms', () => {
      expect(samplesDue(start, 0, start)).toBe(1);
      expect(samplesDue(start, 1, start + 9)).toBe(0);
      expect(samplesDue(start, 1, start + 10)).toBe(1);
    });

    it('catches up the samples a late tick missed, so the feed keeps 100 Hz', () => {
      expect(samplesDue(start, 1, start + 45)).toBe(4);
      expect(samplesDue(start, 5, start + 45)).toBe(0);
    });
  });

  describe('pluginZoomAmount', () => {
    it("turns a magnification into the zoom plugin's amount, which scales the range by 2 - amount", () => {
      expect(pluginZoomAmount(2)).toBe(1.5);
      expect(pluginZoomAmount(1)).toBe(1);
      expect(2 - pluginZoomAmount(4)).toBe(0.25);
      expect(2 - pluginZoomAmount(0.5)).toBe(2);
    });
  });
});
