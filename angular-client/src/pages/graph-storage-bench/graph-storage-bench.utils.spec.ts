import { savedGraphFileParts } from '../graph-page/saved-graphs/saved-graph.utils';
import { benchGraph, BENCH_GRAPH_POINTS, countWrongPoints, fromJson } from './graph-storage-bench.utils';

describe('benchGraph', () => {
  const graph = benchGraph(1, 2_000);

  it('is the 1.2M points the graph-storage spikes measure with: 10 topics at 100 Hz for 20 minutes', () => {
    expect(BENCH_GRAPH_POINTS).toBe(1_200_000);
    expect(graph.lines.length).toBe(10);
    const { times } = graph.lines[0].points;
    expect((times[1_999] - times[0]) / 1_999).toBeCloseTo(10, 1);
  });

  it('is the same every time, so a stored graph can be checked against it, and different for each number', () => {
    expect(benchGraph(1, 2_000).lines[3]).toEqual(graph.lines[3]);
    expect(benchGraph(2, 2_000).lines[3].points.values).not.toEqual(graph.lines[3].points.values);
  });

  it("holds values as the client gets them: 32-bit floats, through the server's shortest decimal text", () => {
    for (const { points } of graph.lines) {
      for (const value of points.values) {
        const digits = String(value).replace(/^-?0?\.?0*|\D/g, '').length;
        expect(digits).toBeLessThanOrEqual(9);
      }
    }
  });

  it('is noisy: a full-precision topic never repeats a value from one point to the next', () => {
    const { values } = graph.lines[2].points;
    expect(values.filter((v, i) => i > 0 && v === values[i - 1]).length).toBe(0);
  });
});

describe('fromJson', () => {
  it("reads #861's JSON as the in-memory series #1099 draws", () => {
    const graph = benchGraph(1, 50);

    const series = fromJson(savedGraphFileParts({ id: 1, savedAt: 0, ...graph }).join(''));

    expect(series.map(({ key }) => key)).toEqual(graph.lines.map(({ topic }) => `${topic} 0`));
    expect(series[4].times).toEqual(graph.lines[4].points.times);
    expect(series[4].values).toEqual(graph.lines[4].points.values);
  });
});

describe('countWrongPoints', () => {
  const { points } = benchGraph(1, 500).lines[0];
  const drawn = (from: number, to: number) =>
    Array.from(points.times.subarray(from, to), (x, i) => ({ x, y: points.values[from + i] }));
  const range = { min: points.times[100], max: points.times[200] };

  it('is 0 for exactly the original points in view, with or without the ones either side', () => {
    expect(countWrongPoints(drawn(100, 201), points, range)).toBe(0);
    expect(countWrongPoints(drawn(99, 202), points, range)).toBe(0);
  });

  it('counts points missing, changed or added', () => {
    expect(countWrongPoints(drawn(102, 201), points, range)).toBe(2);
    const changed = drawn(100, 201);
    changed[5].y += 1e-9;
    expect(countWrongPoints(changed, points, range)).toBe(2);
    expect(countWrongPoints([...drawn(100, 201), { x: range.max - 0.5, y: 0 }], points, range)).toBe(1);
  });
});
