import { BENCH_TOPICS, benchValue, buildBenchSavedGraph, SAVED_POINTS, SAVED_WINDOW_MS } from './overlay-bench.utils';

describe('overlay bench data', () => {
  it('names ten topics Bench/T0..Bench/T9', () => {
    expect(BENCH_TOPICS).toEqual(Array.from({ length: 10 }, (_, i) => `Bench/T${i}`));
  });

  it('gives topic i the value 20i + 10 sin(2 pi t / ((5 + i) s)) + 2 sin(2 pi t / 137 ms)', () => {
    expect(benchValue(3, 0)).toBe(60);
    const t = 1234;
    expect(benchValue(2, t)).toBeCloseTo(
      40 + 10 * Math.sin((2 * Math.PI * t) / 7000) + 2 * Math.sin((2 * Math.PI * t) / 137),
      12
    );
  });

  it('saves 20 minutes of every topic at 100 Hz, from the given start, shifted 1 s from the live values', () => {
    const graph = buildBenchSavedGraph(1_797_000_000_000);

    expect(SAVED_POINTS).toBe(120_000);
    expect(SAVED_WINDOW_MS).toBe(1_200_000);
    expect(graph.start).toBe(1_797_000_000_000);
    expect(graph.durationMs).toBe(1_199_990);
    expect(graph.series.map((s) => s.label)).toEqual(BENCH_TOPICS.map((topic) => `${topic} 0`));
    const { points } = graph.series.at(4)!;
    expect(points.length).toBe(2 * SAVED_POINTS);
    expect(points[2 * 500]).toBe(5000);
    expect(points[2 * 500 + 1]).toBeCloseTo(benchValue(4, 5000 + 1000), 4);
  });
});
