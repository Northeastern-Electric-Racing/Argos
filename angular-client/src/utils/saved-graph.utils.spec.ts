import { BehaviorSubject } from 'rxjs';
import { GraphData, ObservableGraphInfo } from './types.utils';
import { parseSavedGraphFile, snapshotGraph, toGraphValues } from './saved-graph.utils';

const shown = (label: string, lines: GraphData[][]): ObservableGraphInfo => ({
  label,
  updates: new BehaviorSubject(lines)
});

describe('saved-graph utils', () => {
  const speed = [
    [
      { x: 1000, y: 12.5 },
      { x: 2000, y: 13 }
    ]
  ];
  const cells = [[{ x: 1000, y: 3.6 }], [{ x: 1000, y: 3.7 }]];

  it('snapshots each shown topic with its unit and every line of its values', () => {
    const graph = snapshotGraph(
      'Run #3',
      [
        { name: 'VCU/CarState/speed', unit: 'm/s' },
        { name: 'BMS/Cells', unit: 'V' }
      ],
      [shown('VCU/CarState/speed', speed), shown('BMS/Cells', cells)]
    );

    expect(graph).toEqual({
      version: 1,
      source: 'Run #3',
      series: [
        {
          topic: 'VCU/CarState/speed',
          unit: 'm/s',
          lines: [
            [
              [1000, 12.5],
              [2000, 13]
            ]
          ]
        },
        { topic: 'BMS/Cells', unit: 'V', lines: [[[1000, 3.6]], [[1000, 3.7]]] }
      ]
    });
  });

  it('leaves out topics with nothing shown', () => {
    const graph = snapshotGraph('Run #3', [{ name: 'Empty', unit: '' }], [shown('Empty', [])]);

    expect(graph.series).toEqual([]);
  });

  it('redraws a snapshot as the values it was taken from', () => {
    const graph = snapshotGraph(
      'Run #3',
      [{ name: 'VCU/CarState/speed', unit: 'm/s' }],
      [shown('VCU/CarState/speed', speed)]
    );

    const values = toGraphValues(graph);

    expect(values.map((v) => [v.label, v.updates.value])).toEqual([['VCU/CarState/speed', speed]]);
  });

  it('reads an exported file back as a graph to save', () => {
    const graph = snapshotGraph(
      'Run #3',
      [{ name: 'VCU/CarState/speed', unit: 'm/s' }],
      [shown('VCU/CarState/speed', speed)]
    );
    const exported = JSON.stringify({ id: 4, name: 'Accel', savedAt: 1, graph });

    expect(parseSavedGraphFile(exported)).toEqual({ name: 'Accel', graph });
  });

  it('rejects a file that is not a saved graph', () => {
    expect(parseSavedGraphFile('not json')).toBeNull();
    expect(parseSavedGraphFile(JSON.stringify({ name: 'Pack', topicNames: ['a'] }))).toBeNull();
    expect(parseSavedGraphFile(JSON.stringify({ name: 'x', graph: { version: 2, source: '', series: [] } }))).toBeNull();
  });
});
