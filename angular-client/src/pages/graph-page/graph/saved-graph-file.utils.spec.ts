import { layOut, parseSavedGraphFile } from './saved-graph-file.utils';

/** A file as #861's prototype exports it. */
const file = (series: unknown, name: unknown = 'Run 12'): string =>
  JSON.stringify({ id: 4, name, savedAt: 1, graph: { version: 1, source: 'Run #12', series } });

describe('parseSavedGraphFile', () => {
  it('reads every line of every topic at its saved times and values, keyed as the graph keys live series', () => {
    const parsed = parseSavedGraphFile(
      file([
        {
          topic: 'VCU/CarState/speed',
          unit: 'm/s',
          lines: [
            [
              [1000.5, 12.123456789],
              [2000, -13]
            ]
          ]
        },
        { topic: 'BMS/Cells', unit: 'V', lines: [[[1000, 3.6]], [[1000, 3.7]]] }
      ])
    );

    expect(parsed?.name).toBe('Run 12');
    expect(parsed?.series.map(({ key, times, values }) => [key, [...times], [...values]])).toEqual([
      ['VCU/CarState/speed 0', [1000.5, 2000], [12.123456789, -13]],
      ['BMS/Cells 0', [1000], [3.6]],
      ['BMS/Cells 1', [1000], [3.7]]
    ]);
  });

  it('leaves out lines with no points', () => {
    const parsed = parseSavedGraphFile(file([{ topic: 'T', unit: '', lines: [[], [[1, 2]]] }]));

    expect(parsed?.series.map(({ key }) => key)).toEqual(['T 1']);
  });

  it.each([
    ['text that is not JSON', 'not json'],
    ['another kind of file', JSON.stringify({ name: 'Pack', topicNames: ['a'] })],
    ['a file without a name', file([{ topic: 'T', unit: '', lines: [[[1, 2]]] }], null)],
    ['a graph with no points', file([{ topic: 'T', unit: '', lines: [[]] }])],
    ['a value that is not a number', file([{ topic: 'T', unit: '', lines: [[[1, null]]] }])],
    ['a point that is not a pair', file([{ topic: 'T', unit: '', lines: [[7]] }])],
    ['a line that is not a list', file([{ topic: 'T', unit: '', lines: ['x'] }])],
    // Drawing searches the times in order, and sorting them would change the line's shape
    ['points out of time order', file([{ topic: 'T', unit: '', lines: [[[2, 1], [1, 1]]] }])] // prettier-ignore
  ])('rejects %s', (_, text) => {
    expect(parseSavedGraphFile(text)).toBeNull();
  });
});

describe('layOut', () => {
  const series = (key: string, ...times: number[]) => ({
    key,
    times: Float64Array.from(times),
    values: Float64Array.from(times, () => 0)
  });

  it('starts every saved graph at the same time by its offset, in a window as long as the longest', () => {
    const monday = { id: 'a', name: 'Monday', series: [series('V 0', 1_000, 61_000), series('I 0', 3_000, 4_000)] };
    const friday = { id: 'b', name: 'Friday', series: [series('V 0', 500_000, 590_000)] };

    const { graphs, xWindow } = layOut([monday, friday], 1_000_000);

    // One offset a graph, from its earliest point, so its topics stay in step with each other
    expect(graphs.map(({ offsetMs }) => offsetMs)).toEqual([999_000, 500_000]);
    expect(graphs.map((graph) => graph.series)).toEqual([monday.series, friday.series]);
    expect(xWindow).toEqual({ min: 1_000_000, max: 1_090_000 });
  });

  it('gives saved graphs of a single moment a window all the same', () => {
    const { xWindow } = layOut([{ id: 'a', name: 'Blip', series: [series('V 0', 5)] }], 100);

    expect(xWindow.max - xWindow.min).toBe(1_000);
  });
});
