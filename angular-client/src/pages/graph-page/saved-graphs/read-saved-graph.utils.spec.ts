import { syntheticRun } from 'src/pages/overlay-bench/synthetic-run.utils';
import { timeAt, timeColumn, valueAt, valueColumn } from './packed-columns.utils';
import { readSavedGraph } from './read-saved-graph.utils';
import { packSavedGraph, SavedGraph, SavedLine } from './saved-graph-file.utils';

const pointsOf = ({ times, values }: SavedLine) => Array.from(times.raw, (_, i) => [timeAt(times, i), valueAt(values, i)]);
const text = (content: unknown) => new TextEncoder().encode(JSON.stringify(content));

describe('readSavedGraph', () => {
  const lines = syntheticRun(3, 5_000);
  const about = { name: 'Lap 3', savedAt: 1766620800000 };
  const packed: SavedGraph = {
    ...about,
    source: 'Run #3',
    series: lines.map(({ topic, unit, times, values }) => ({
      topic,
      unit,
      lines: [{ times: timeColumn(times), values: valueColumn(values) }]
    }))
  };
  /** The same graph as #861 exports it. */
  const json = {
    id: 4,
    ...about,
    graph: {
      version: 1,
      source: 'Run #3',
      series: lines.map(({ topic, unit, times, values }) => ({
        topic,
        unit,
        lines: [Array.from(times, (time, i) => [time, values[i]])]
      }))
    }
  };

  it('reads the same points from a packed file and from the JSON #861 exports', async () => {
    const fromPacked = await readSavedGraph(await packSavedGraph(packed));
    const fromJson = await readSavedGraph(text(json));

    expect(fromPacked).toEqual(packed);
    expect({ ...fromJson, series: [] }).toEqual({ ...packed, series: [] });
    fromJson.series.forEach((series, s) => {
      expect([series.topic, series.unit]).toEqual([lines[s].topic, lines[s].unit]);
      expect(pointsOf(series.lines[0])).toEqual(json.graph.series[s].lines[0]);
      expect(pointsOf(fromPacked.series[s].lines[0])).toEqual(json.graph.series[s].lines[0]);
    });
  });

  it.each([
    ['other JSON', text({ name: 'Pack', topicNames: ['a'] })],
    ['a later JSON version', text({ ...json, graph: { ...json.graph, version: 2 } })],
    ['JSON cut short', text(json).slice(0, -1)],
    ['another file', new TextEncoder().encode('time,Voltage')]
  ])('says %s is not a saved graph', async (_, file) => {
    await expect(readSavedGraph(file)).rejects.toThrow('Not a saved graph');
  });
});
