import { BehaviorSubject } from 'rxjs';
import { GraphData, ObservableGraphInfo } from 'src/utils/types.utils';
import { parseGraphJson, snapshotGraph } from './graph-snapshot.utils';

const shown = (label: string, lines: GraphData[][]): ObservableGraphInfo => ({ label, updates: new BehaviorSubject(lines) });

describe('snapshotGraph', () => {
  it('takes every point of each shown topic, a line per value, with its unit', () => {
    const snapshot = snapshotGraph(
      'Run #3',
      [
        { name: 'VCU/CarState/speed', unit: 'm/s' },
        { name: 'BMS/Cells', unit: 'V' }
      ],
      [
        shown('VCU/CarState/speed', [
          [
            { x: 1000, y: 12.5 },
            { x: 2000, y: 13.123456 }
          ]
        ]),
        shown('BMS/Cells', [[{ x: 1000, y: 3.6 }], [{ x: 1000, y: 3.7 }]])
      ]
    );

    expect(snapshot).toEqual({
      source: 'Run #3',
      lines: [
        {
          topic: 'VCU/CarState/speed',
          unit: 'm/s',
          index: 0,
          times: Float64Array.from([1000, 2000]),
          values: Float64Array.from([12.5, 13.123456])
        },
        { topic: 'BMS/Cells', unit: 'V', index: 0, times: Float64Array.from([1000]), values: Float64Array.from([3.6]) },
        { topic: 'BMS/Cells', unit: 'V', index: 1, times: Float64Array.from([1000]), values: Float64Array.from([3.7]) }
      ]
    });
  });

  it('leaves out topics with nothing shown', () => {
    expect(snapshotGraph('Run #3', [{ name: 'Empty', unit: '' }], [shown('Empty', [])]).lines).toEqual([]);
  });
});

describe('parseGraphJson', () => {
  const graph = { version: 1, source: 'Run #3', series: [{ topic: 'Speed', unit: 'm/s', lines: [[[1000, 12.5]]] }] };

  it('reads a graph exported as JSON, ignoring its id', () => {
    expect(parseGraphJson(JSON.stringify({ id: 4, name: 'Accel', savedAt: 5, graph }))).toEqual({
      name: 'Accel',
      source: 'Run #3',
      lines: [{ topic: 'Speed', unit: 'm/s', index: 0, times: Float64Array.from([1000]), values: Float64Array.from([12.5]) }]
    });
  });

  it.each([
    ['text that is not JSON', 'nope'],
    ['JSON with no graph', '{"name":"Accel"}'],
    ['another version', JSON.stringify({ name: 'Accel', graph: { ...graph, version: 2 } })],
    [
      'lines that are not pairs',
      JSON.stringify({ name: 'Accel', graph: { ...graph, series: [{ ...graph.series[0], lines: [[1]] }] } })
    ]
  ])('refuses %s', (_, text) => {
    expect(parseGraphJson(text)).toBeNull();
  });
});
