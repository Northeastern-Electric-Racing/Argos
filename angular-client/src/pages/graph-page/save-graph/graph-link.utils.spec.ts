import { decodeGraph, downsample, encodeGraphToFit } from './graph-link.utils';
import { SavedGraph } from './saved-graph.utils';

const graph = (count: number, lines = 1): SavedGraph => ({
  source: 'Run #12',
  multipleYAxes: false,
  yMin: null,
  yMax: null,
  series: Array.from({ length: lines }, (_line, i) => ({
    topic: `noise/${i}`,
    index: 0,
    points: Array.from({ length: count }, (_point, j) => ({ x: 1_700_000_000_000 + j * 25, y: Math.sin(i + j) * j }))
  }))
});

describe('graph links', () => {
  it('carries a graph that fits at full resolution, in characters a URL fragment needs no escapes for', async () => {
    const { encoded, maxPointsPerSeries } = await encodeGraphToFit(graph(50), 10_000);
    expect(encoded).toMatch(/^[\w-]+$/);
    expect(maxPointsPerSeries).toBeUndefined();
    expect(await decodeGraph(encoded)).toEqual(graph(50));
  });

  it('thins the lines of one that does not fit until it does', async () => {
    const { encoded, maxPointsPerSeries } = await encodeGraphToFit(graph(5000), 10_000);
    expect(encoded.length).toBeLessThanOrEqual(10_000);
    const [line] = (await decodeGraph(encoded)).series;
    expect(line.points.length).toBeLessThanOrEqual(maxPointsPerSeries!);
    expect(line.points.length).toBeGreaterThan(100);
  });

  it('refuses a graph with too many lines to fit at all', async () => {
    await expect(encodeGraphToFit(graph(100, 200), 1_000)).rejects.toThrow('too many lines');
  });

  it('refuses a payload that is cut short or not a graph', async () => {
    const { encoded } = await encodeGraphToFit(graph(50), 10_000);
    await expect(decodeGraph(encoded.slice(0, 40))).rejects.toThrow('broken or incomplete');
    await expect(decodeGraph('not-a-graph')).rejects.toThrow('broken or incomplete');
  });

  it('thins a line to at most the given points, keeping its ends and extremes', () => {
    const points = Array.from({ length: 1000 }, (_, i) => ({ x: i, y: i === 500 ? 99 : i === 600 ? -99 : 0 }));
    const kept = downsample(points, 100);
    expect(kept.length).toBeLessThanOrEqual(100);
    expect(kept[0]).toEqual(points[0]);
    expect(kept.at(-1)).toEqual(points.at(-1));
    expect(kept).toContainEqual({ x: 500, y: 99 });
    expect(kept).toContainEqual({ x: 600, y: -99 });
  });
});
