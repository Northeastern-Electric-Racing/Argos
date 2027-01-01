import { parseSavedGraph, SavedGraph, savedGraphToJson, toTopicValues } from './saved-graph.utils';

const GRAPH: SavedGraph = {
  source: 'Run #12',
  multipleYAxes: true,
  yMin: null,
  yMax: 450,
  series: [
    {
      topic: 'BMS/Pack/Voltage',
      index: 0,
      points: [
        { x: 1_700_000_000_000, y: 400.1234 },
        { x: 1_700_000_000_100, y: -3.5 }
      ]
    },
    { topic: 'VCU/IMU/Accel', index: 2, points: [] }
  ]
};

describe('saved graph', () => {
  it('reads back what it wrote', () => {
    expect(parseSavedGraph(savedGraphToJson(GRAPH))).toEqual(GRAPH);
  });

  it('leaves out points JSON cannot hold', () => {
    const graph = {
      ...GRAPH,
      series: [
        {
          topic: 'V',
          index: 0,
          points: [
            { x: 1, y: NaN },
            { x: 2, y: 3 }
          ]
        }
      ]
    };
    expect(parseSavedGraph(savedGraphToJson(graph)).series[0].points).toEqual([{ x: 2, y: 3 }]);
  });

  it.each([
    ['not JSON', 'time,V'],
    ['other JSON', '{"name":"preset"}'],
    ['null', 'null'],
    ['a graph with broken series', '{"format":"argos-graph","series":[{"topic":"V","index":0,"points":[[1]]}]}'],
    ['a value index no topic has', '{"format":"argos-graph","series":[{"topic":"V","index":1e9,"points":[]}]}']
  ])('refuses %s', (_what, text) => {
    expect(() => parseSavedGraph(text)).toThrow('not a saved Argos graph');
  });

  it('groups the lines by topic, each at its value index', () => {
    const at = (topic: string, index: number, y: number) => ({ topic, index, points: [{ x: 0, y }] });
    const topics = toTopicValues([at('Accel', 0, 1), at('SoC', 0, 87), at('Accel', 2, 3)]);
    expect([...topics.keys()]).toEqual(['Accel', 'SoC']);
    expect(topics.get('Accel')).toEqual([[{ x: 0, y: 1 }], [], [{ x: 0, y: 3 }]]);
  });
});
