import { BehaviorSubject } from 'rxjs';
import { GraphData, ObservableGraphInfo } from 'src/utils/types.utils';
import { formatBytes, parseSavedGraphFile, savedGraphFileParts, snapshotLines } from './saved-graph.utils';

const shown = (label: string, lines: GraphData[][]): ObservableGraphInfo => ({
  label,
  updates: new BehaviorSubject(lines)
});
const pairs = ({ times, values }: { times: Float64Array; values: Float64Array }) =>
  Array.from(times, (t, i) => [t, values[i]]);

describe('snapshotLines', () => {
  it("takes every value of each topic shown, with the topic's unit", () => {
    const lines = snapshotLines(
      [{ name: 'BMS/Cells', unit: 'V' }],
      [
        shown('BMS/Cells', [[{ x: 1000, y: 3.6 }], [{ x: 1000, y: 3.7 }]]),
        shown('Not/Known/Here', [[{ x: 5, y: 1.23456789 }]])
      ]
    );

    expect(lines.map(({ topic, unit, index, points }) => [topic, unit, index, pairs(points)])).toEqual([
      ['BMS/Cells', 'V', 0, [[1000, 3.6]]],
      ['BMS/Cells', 'V', 1, [[1000, 3.7]]],
      ['Not/Known/Here', '', 0, [[5, 1.23456789]]]
    ]);
  });

  it('leaves out topics with nothing shown', () => {
    expect(snapshotLines([], [shown('Empty', []), shown('Also empty', [[]])])).toEqual([]);
  });
});

describe('saved-graph files', () => {
  /** A graph as #861 exports it. */
  const file = {
    id: 4,
    name: 'Accel "A"',
    savedAt: 1,
    graph: {
      version: 1,
      source: 'Run #3',
      series: [
        {
          topic: 'BMS/Cells',
          unit: 'V',
          lines: [
            [
              [1000, 3.6],
              [1010.5, 52.371841]
            ],
            [[1000, -3.7e-7]]
          ]
        },
        { topic: 'VCU/Speed', unit: 'mph', lines: [[[1000, null]]] }
      ]
    }
  };

  it("reads one of #861's exports", () => {
    const { name, source, lines } = parseSavedGraphFile(JSON.stringify(file))!;

    expect([name, source]).toEqual(['Accel "A"', 'Run #3']);
    expect(lines.map(({ topic, unit, index, points }) => [topic, unit, index, pairs(points)])).toEqual([
      [
        'BMS/Cells',
        'V',
        0,
        [
          [1000, 3.6],
          [1010.5, 52.371841]
        ]
      ],
      ['BMS/Cells', 'V', 1, [[1000, -3.7e-7]]],
      // JSON has no NaN and writes null; read as 0 it would be a value nobody measured
      ['VCU/Speed', 'mph', 0, [[1000, NaN]]]
    ]);
  });

  it('writes back exactly the file it read', () => {
    const text = JSON.stringify(file);
    const { name, source, lines } = parseSavedGraphFile(text)!;

    expect(savedGraphFileParts({ id: 4, name, savedAt: 1, source, lines }).join('')).toBe(text);
  });

  it('keeps the place of a value with no points, so the ones after it stay the same values of the topic', () => {
    const lines = [[], [[1, 1]], [], [[1, 3]]];
    const text = JSON.stringify({
      ...file,
      graph: { ...file.graph, series: [{ topic: 'BMS/Cells', unit: 'V', lines }] }
    });
    const read = parseSavedGraphFile(text)!;

    expect(read.lines.map(({ index }) => index)).toEqual([1, 3]);
    expect(JSON.parse(savedGraphFileParts({ id: 4, savedAt: 1, ...read }).join('')).graph.series[0].lines).toEqual(lines);
  });

  it('rejects what is not a saved graph, down to a point that is not a pair of numbers', () => {
    const withLine = (line: unknown) =>
      JSON.stringify({ ...file, graph: { ...file.graph, series: [{ topic: 'T', unit: '', lines: [line] }] } });

    for (const text of [
      'not json',
      'null',
      JSON.stringify({ name: 'Pack', topicNames: ['a'] }),
      JSON.stringify({ name: 'x', graph: { version: 2, source: '', series: [] } }),
      withLine('nope'),
      withLine([[1000, '3.6']]),
      withLine([[null, 3.6]]),
      withLine([1000, 3.6])
    ]) {
      expect(parseSavedGraphFile(text)).toBeNull();
    }
  });

  it('rejects a graph with no points, which would open as nothing', () => {
    expect(parseSavedGraphFile(JSON.stringify({ ...file, graph: { ...file.graph, series: [] } }))).toBeNull();
  });
});

describe('formatBytes', () => {
  it.each([
    [900, '1 KB'],
    [25_600_000, '25.6 MB'],
    [128_400_000, '128 MB'],
    [2_340_000_000, '2.3 GB']
  ])('writes %i as %s', (bytes, text) => {
    expect(formatBytes(bytes)).toBe(text);
  });
});
