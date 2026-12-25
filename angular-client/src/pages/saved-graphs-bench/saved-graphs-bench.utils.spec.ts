import { toSavedSeries } from './saved-graphs-bench.utils';

describe('toSavedSeries', () => {
  it('holds each line of a whole graph as its own series, keyed as the graph keys live ones', () => {
    const lines: [number, number][][] = [
      [
        [1000, 12.5],
        [1010, 12.6]
      ],
      [[1000, 3]]
    ];

    expect(toSavedSeries({ id: 1, name: 'Accel', graph: { series: [{ topic: 'Speed', lines }] } })).toEqual([
      { key: 'Speed 0', times: Float64Array.of(1000, 1010), values: Float64Array.of(12.5, 12.6) },
      { key: 'Speed 1', times: Float64Array.of(1000), values: Float64Array.of(3) }
    ]);
  });
});
