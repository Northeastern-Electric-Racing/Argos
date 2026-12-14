import { firstValueFrom } from 'rxjs';
import { buildCsv } from './graph-chart.utils';
import { parseSavedGraph, SavedGraph, savedGraphToCsv, savedGraphToJson, toGraphInfo } from './saved-graph.utils';

const graph: SavedGraph = {
  source: 'Run #12',
  savedAt: Date.UTC(2026, 11, 14, 15, 30),
  multipleYAxes: true,
  yMin: -5,
  yMax: 450.5,
  series: new Map([
    [
      'BMS/Pack/Voltage 0',
      [
        { x: 1_765_700_000_000, y: 401.1234 },
        { x: 1_765_700_000_025, y: 401.0001 }
      ]
    ],
    [
      'VCU/IMU/Accelerometer 0',
      [
        { x: 1_765_700_000_010, y: -0.0012 },
        { x: 1_765_700_000_250, y: 0.5 }
      ]
    ],
    ['VCU/IMU/Accelerometer 2', [{ x: 1_765_700_000_250, y: 9.8066 }]]
  ])
};

describe('saved graph files', () => {
  it('reads back a saved JSON graph exactly', () => {
    expect(parseSavedGraph(savedGraphToJson(graph), 'graph.json')).toEqual(graph);
  });

  it('reads back a saved CSV graph exactly, view and source included', () => {
    expect(parseSavedGraph(savedGraphToCsv(graph), 'graph.csv')).toEqual(graph);
  });

  it("opens the graph's plain Save CSV, with the default view and the file's name as its source", () => {
    const parsed = parseSavedGraph(buildCsv(graph.series), 'argos-graph-2026.csv');

    expect(parsed.series).toEqual(graph.series);
    expect(parsed).toMatchObject({ source: 'argos-graph-2026.csv', multipleYAxes: false, yMin: null, yMax: null });
  });

  it('opens a CSV re-saved by a spreadsheet, with quoted headers and blank trailing lines', () => {
    const csv = 'time,"BMS/Pack/Voltage",\'-Odd/Topic 1\n2025-12-14T08:13:20.000Z,400,-1\n\n';

    expect(parseSavedGraph(csv, 'edited.csv').series).toEqual(
      new Map([
        ['BMS/Pack/Voltage 0', [{ x: 1_765_700_000_000, y: 400 }]],
        ['-Odd/Topic 1', [{ x: 1_765_700_000_000, y: -1 }]]
      ])
    );
  });

  it.each([
    ['graph.json', 'not json', /not valid JSON/],
    ['graph.json', '{"format":"preset"}', /not an Argos graph/],
    ['graph.csv', 'speed\n1', /time column/],
    ['graph.csv', 'time,V\nyesterday,1', /Line 2/],
    ['graph.csv', 'time,V\n2025-12-14T08:13:20.000Z,fast', /Line 2/],
    ['graph.txt', '', /\.json or \.csv/]
  ])('explains why %s holding %j cannot be opened', (name, text, message) => {
    expect(() => parseSavedGraph(text, name)).toThrow(message);
  });

  it("hands the graph each topic's values in series order, skipping values that were not saved", async () => {
    const info = toGraphInfo(graph.series);

    expect(info.map((topic) => topic.label)).toEqual(['BMS/Pack/Voltage', 'VCU/IMU/Accelerometer']);
    const accelerometer = await firstValueFrom(info[1].updates);
    expect(accelerometer.length).toBe(3);
    expect(1 in accelerometer).toBe(false);
    expect(accelerometer[2]).toEqual([{ x: 1_765_700_000_250, y: 9.8066 }]);
  });
});
