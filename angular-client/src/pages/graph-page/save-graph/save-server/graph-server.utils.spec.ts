import type { SavedGraph } from '../saved-graph.utils';
import { fromServerGraph, toServerGraph } from './graph-server.utils';

const graph: SavedGraph = {
  source: 'Run #3',
  multipleYAxes: false,
  yMin: null,
  yMax: null,
  series: [
    { topic: 'VCU/CarState/speed', index: 0, points: [{ x: 1000, y: 12.5 }] },
    // Its value 0 was hidden from the legend
    { topic: 'VCU/IMU/Accel', index: 1, points: [{ x: 1000, y: -0.2 }] }
  ]
};

describe('server-saved graphs', () => {
  it("sends #861's format: a topic's lines at their value index, as [time, value] pairs", () => {
    expect(toServerGraph(graph)).toEqual({
      version: 1,
      source: 'Run #3',
      series: [
        { topic: 'VCU/CarState/speed', unit: '', lines: [[[1000, 12.5]]] },
        { topic: 'VCU/IMU/Accel', unit: '', lines: [[], [[1000, -0.2]]] }
      ]
    });
  });

  it('reads back the lines it sent', () => {
    expect(fromServerGraph(toServerGraph(graph))).toEqual(graph);
  });
});
