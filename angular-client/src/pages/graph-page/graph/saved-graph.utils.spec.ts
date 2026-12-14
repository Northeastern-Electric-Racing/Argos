import { firstValueFrom } from 'rxjs';
import { buildCsv } from './graph-chart.utils';
import { parseSavedGraph, SavedGraph, savedGraphToJson, toGraphInfo } from './saved-graph.utils';

const graph: SavedGraph = {
  source: 'Run #12',
  multipleYAxes: true,
  yMin: -5,
  yMax: 450.5,
  series: [
    {
      topic: 'BMS/Pack/Voltage',
      index: 0,
      points: [
        { x: 1_765_700_000_000, y: 401.1234 },
        { x: 1_765_700_000_025, y: 401.0001 }
      ]
    },
    {
      topic: 'VCU/IMU/Accelerometer',
      index: 0,
      points: [
        { x: 1_765_700_000_010, y: -0.0012 },
        { x: 1_765_700_000_250, y: 0.5 }
      ]
    },
    { topic: 'VCU/IMU/Accelerometer', index: 2, points: [{ x: 1_765_700_000_250, y: 9.8066 }] }
  ]
};

/** The series as the graph keys them, "<topic> <index>", which is what Save CSV takes. */
const keyed = (series: SavedGraph['series']) =>
  new Map(series.map(({ topic, index, points }) => [`${topic} ${index}`, points]));

/** A JSON graph file holding the given series. */
const jsonWith = (series: unknown) => JSON.stringify({ format: 'argos-graph', version: 1, series });

describe('saved graph files', () => {
  it('reads back a saved JSON graph exactly', () => {
    expect(parseSavedGraph(savedGraphToJson(graph), 'graph.json')).toEqual(graph);
  });

  it('records when the graph was saved', () => {
    expect(JSON.parse(savedGraphToJson(graph)).savedAt).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/);
  });

  it('leaves out values that are not numbers when saving', () => {
    const series = [
      {
        topic: 'V',
        index: 0,
        points: [
          { x: 1, y: NaN },
          { x: 2, y: 3 },
          { x: 4, y: Infinity }
        ]
      }
    ];

    expect(parseSavedGraph(savedGraphToJson({ ...graph, series }), 'graph.json').series).toEqual([
      { topic: 'V', index: 0, points: [{ x: 2, y: 3 }] }
    ]);
  });

  it('skips null values in a JSON file, as JSON writes a NaN', () => {
    const text = jsonWith([
      {
        topic: 'V',
        index: 0,
        points: [
          [1, null],
          [2, 3]
        ]
      }
    ]);

    expect(parseSavedGraph(text, 'graph.json').series).toEqual([{ topic: 'V', index: 0, points: [{ x: 2, y: 3 }] }]);
  });

  it("opens the graph's Save CSV, with the default view and the file's name as its source", () => {
    const parsed = parseSavedGraph(buildCsv(keyed(graph.series)), 'argos-graph-2026.csv');

    expect(parsed).toEqual({ ...graph, source: 'argos-graph-2026.csv', multipleYAxes: false, yMin: null, yMax: null });
  });

  it('opens a CSV re-saved by a spreadsheet, with quoted headers and blank trailing lines', () => {
    const csv = 'time,"BMS/Pack/Voltage",\'-Odd/Topic 1\n2025-12-14T08:13:20.000Z,400,-1\n\n';

    expect(parseSavedGraph(csv, 'edited.csv').series).toEqual([
      { topic: 'BMS/Pack/Voltage', index: 0, points: [{ x: 1_765_700_000_000, y: 400 }] },
      { topic: '-Odd/Topic', index: 1, points: [{ x: 1_765_700_000_000, y: -1 }] }
    ]);
  });

  it('reads CSV times with a UTC offset', () => {
    const csv = 'time,V\n2025-12-14T03:13:20-05:00,1\n';

    expect(parseSavedGraph(csv, 'graph.csv').series[0].points).toEqual([{ x: 1_765_700_000_000, y: 1 }]);
  });

  it('skips NaN cells in a CSV, as Save CSV writes a value that is not a number', () => {
    const csv = 'time,V\n2025-12-14T08:13:20.000Z,NaN\n2025-12-14T08:13:21.000Z,2\n';

    expect(parseSavedGraph(csv, 'graph.csv').series[0].points).toEqual([{ x: 1_765_700_001_000, y: 2 }]);
  });

  it.each([
    ['graph.json', 'not json', /not valid JSON/],
    ['graph.json', '{"format":"preset"}', /not an Argos graph/],
    ['graph.json', jsonWith([null]), /Series 1 is not/],
    ['graph.json', jsonWith([{ name: 'V 0', points: [] }]), /Series 1 is not/],
    ['graph.json', jsonWith([{ topic: 'V', index: -1, points: [] }]), /Series 1 is not/],
    [
      'graph.json',
      jsonWith([
        { topic: 'V', index: 0, points: [[1, 2]] },
        { topic: 'V', index: 1, points: [[1]] }
      ]),
      /Series 2 is not/
    ],
    ['graph.csv', 'speed\n1', /time column/],
    ['graph.csv', 'time,Pack Voltage\n', /Column "Pack Voltage"/],
    ['graph.csv', 'time,V,\n', /Column ""/],
    ['graph.csv', 'time,V,V 0\n', /Column "V 0" repeats/],
    ['graph.csv', 'time,V\nyesterday,1', /Line 2/],
    // What a spreadsheet writes on re-save: no zone, so it would be read in local time, hours off
    ['graph.csv', 'time,V\n2025-12-14 08:13:20,1', /Line 2: "2025-12-14 08:13:20" is not an ISO 8601 time/],
    ['graph.csv', 'time,V\n2025-12-14T08:13:20.000Z,fast', /Line 2/]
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
