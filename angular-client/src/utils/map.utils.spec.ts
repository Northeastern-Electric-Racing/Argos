import {
  draftLineGeoJson,
  fixAt,
  lastDriven,
  pointOnLines,
  linePoints,
  linesGeoJson,
  pointGeoJson,
  pointsGeoJson,
  toFix,
  traceAt,
  traceBetween,
  traceGeoJson
} from './map.utils';
import { DataValue } from './socket.utils';
import { Coordinate, Track } from './types.utils';

const point = (lat: string, lon: string, time: string): DataValue => ({ values: [lat, lon], time, unit: 'deg' });

const track: Track = {
  id: 1,
  name: 'Loop',
  startLine: { a: { lat: 42, lon: -84 }, b: { lat: 42.1, lon: -84.1 } },
  finishLine: { a: { lat: 43, lon: -85 }, b: { lat: 43.1, lon: -85.1 } }
};

describe('toFix', () => {
  it('reads latitude then longitude from the point values, and the time in ms', () => {
    expect(toFix(point('42.5', '-84.25', '1712345678901'))).toEqual({ lat: 42.5, lon: -84.25, timeMs: 1712345678901 });
  });
});

describe('traceGeoJson', () => {
  it('draws nothing without fixes', () => {
    expect(traceGeoJson([]).geometry.coordinates).toEqual([]);
  });

  it('draws fixes up to 2 s apart as one line in longitude, latitude order', () => {
    expect(
      traceGeoJson([
        { lat: 1, lon: 10, timeMs: 0 },
        { lat: 2, lon: 20, timeMs: 2000 }
      ])
    ).toEqual({
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'MultiLineString',
        coordinates: [
          [
            [10, 1],
            [20, 2]
          ]
        ]
      }
    });
  });

  it('breaks the line where GPS is missing for over 2 s', () => {
    expect(
      traceGeoJson([
        { lat: 1, lon: 10, timeMs: 0 },
        { lat: 2, lon: 20, timeMs: 1000 },
        { lat: 3, lon: 30, timeMs: 4001 },
        { lat: 4, lon: 40, timeMs: 5000 }
      ]).geometry.coordinates
    ).toEqual([
      [
        [10, 1],
        [20, 2]
      ],
      [
        [30, 3],
        [40, 4]
      ]
    ]);
  });
});

describe('pointGeoJson', () => {
  it('draws the point in longitude, latitude order', () => {
    expect(pointGeoJson({ lat: 2, lon: 20 })).toEqual({
      type: 'FeatureCollection',
      features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [20, 2] } }]
    });
  });

  it('gives the point the properties its layer draws it by', () => {
    expect(pointGeoJson({ lat: 2, lon: 20 }, { stale: true }).features[0].properties).toEqual({ stale: true });
  });

  it('draws nothing without a point', () => {
    expect(pointGeoJson(null)).toEqual({ type: 'FeatureCollection', features: [] });
  });
});

describe('pointsGeoJson', () => {
  it('draws each point, in longitude, latitude order', () => {
    expect(
      pointsGeoJson([
        { lat: 2, lon: 20 },
        { lat: 3, lon: 30 }
      ]).features.map(({ geometry }) => geometry)
    ).toEqual([
      { type: 'Point', coordinates: [20, 2] },
      { type: 'Point', coordinates: [30, 3] }
    ]);
  });
});

describe('linesGeoJson', () => {
  it('draws the start and finish lines tagged by kind', () => {
    expect(linesGeoJson(track)).toEqual({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { kind: 'start' },
          geometry: {
            type: 'LineString',
            coordinates: [
              [-84, 42],
              [-84.1, 42.1]
            ]
          }
        },
        {
          type: 'Feature',
          properties: { kind: 'finish' },
          geometry: {
            type: 'LineString',
            coordinates: [
              [-85, 43],
              [-85.1, 43.1]
            ]
          }
        }
      ]
    });
  });

  it('draws only the start line when there is no finish line', () => {
    expect(linesGeoJson({ ...track, finishLine: null }).features.map((feature) => feature.properties.kind)).toEqual([
      'start'
    ]);
  });

  it('draws only the finish line when there is no start line', () => {
    expect(linesGeoJson({ ...track, startLine: null }).features.map((feature) => feature.properties.kind)).toEqual([
      'finish'
    ]);
  });

  it('draws nothing without a track', () => {
    expect(linesGeoJson(null)).toEqual({ type: 'FeatureCollection', features: [] });
  });
});

describe('linePoints', () => {
  it("lists both ends of the start line, then the finish line's", () => {
    expect(linePoints(track)).toEqual([
      { lat: 42, lon: -84 },
      { lat: 42.1, lon: -84.1 },
      { lat: 43, lon: -85 },
      { lat: 43.1, lon: -85.1 }
    ]);
  });

  it('lists nothing for a track without lines', () => {
    expect(linePoints({ ...track, startLine: null, finishLine: null })).toEqual([]);
  });
});

describe('draftLineGeoJson', () => {
  const a = { lat: 42, lon: -84 };

  it('draws the pending end and a preview segment to the cursor', () => {
    expect(draftLineGeoJson(a, { lat: 42.1, lon: -84.1 })).toEqual({
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [-84, 42] } },
        {
          type: 'Feature',
          properties: {},
          geometry: {
            type: 'LineString',
            coordinates: [
              [-84, 42],
              [-84.1, 42.1]
            ]
          }
        }
      ]
    });
  });

  it('draws only the pending end when the cursor is off the map', () => {
    expect(draftLineGeoJson(a, null).features.map((feature) => feature.geometry.type)).toEqual(['Point']);
  });

  it('draws nothing before the first end is placed', () => {
    expect(draftLineGeoJson(null, a)).toEqual({ type: 'FeatureCollection', features: [] });
  });
});

const lat = 42;
const lon = -84;
const metresOfLatitude = 180 / (6371000 * Math.PI);
const metresOfLongitude = metresOfLatitude / Math.cos((lat * Math.PI) / 180);
const fixes = [
  { lat, lon, timeMs: 1000 },
  { lat, lon: lon + 10 * metresOfLongitude, timeMs: 1100 }
];

describe('lastDriven', () => {
  // `metres` north of the first fix, a second apart
  const along = (...metres: number[]) =>
    metres.map((north, index) => ({ lat: 42 + north / 111_195, lon: -84, timeMs: index * 1000 }));

  it('keeps the whole trace until the car has driven that far', () => {
    expect(lastDriven([], 100)).toEqual([]);
    expect(lastDriven(along(0, 30, 60), 100)).toEqual(along(0, 30, 60));
  });

  it('keeps the last fixes that cover the distance', () => {
    const trace = along(0, 40, 80, 120, 160, 200);

    expect(lastDriven(trace, 100)).toEqual(trace.slice(2));
  });

  it("doesn't count a parked car's wandering GPS as driving, and keeps only the start of it", () => {
    const wander = Array.from({ length: 500 }, (_, index) => 200 + (index % 3));
    const trace = along(0, 40, 80, 120, 160, 200, ...wander);

    // from the fix 40 m before the stop back to 100 m driven, and the first 100 fixes of the stop
    expect(lastDriven(trace, 100)).toEqual(trace.slice(2, 5 + 100));
  });
});

describe('fixAt', () => {
  // One screen pixel per metre, y down.
  const toScreen = (point: Coordinate) => ({
    x: (point.lon - lon) / metresOfLongitude,
    y: -(point.lat - lat) / metresOfLatitude
  });

  it('finds the nearest fix drawn within 10 px of the cursor', () => {
    expect(fixAt(fixes, { lat: lat + 6 * metresOfLatitude, lon: lon + 16 * metresOfLongitude }, toScreen)).toEqual(fixes[1]);
  });

  it('finds the nearer of two fixes both drawn within 10 px, with its time', () => {
    expect(fixAt(fixes, { lat, lon: lon + 4 * metresOfLongitude }, toScreen)).toEqual(fixes[0]);
    expect(fixAt(fixes, { lat, lon: lon + 6 * metresOfLongitude }, toScreen)).toEqual(fixes[1]);
  });

  it('finds nothing when the nearest fix is drawn more than 10 px away', () => {
    expect(fixAt(fixes, { lat: lat + 11 * metresOfLatitude, lon }, toScreen)).toBeNull();
  });

  it('finds nothing without fixes', () => {
    expect(fixAt([], { lat, lon }, toScreen)).toBeNull();
  });
});

describe('pointOnLines', () => {
  // One screen pixel per metre, y down, as for fixAt
  const toScreen = (point: Coordinate) => ({
    x: (point.lon - lon) / metresOfLongitude,
    y: -(point.lat - lat) / metresOfLatitude
  });
  const at = (east: number, north = 0) => ({ lat: lat + north * metresOfLatitude, lon: lon + east * metresOfLongitude });

  it('finds the point on a line nearest the cursor, between two fixes, its time as far between theirs', () => {
    expect(pointOnLines([fixes], at(4, 6), toScreen)).toEqual({
      lat: expect.closeTo(lat, 9),
      lon: expect.closeTo(at(4).lon, 9),
      timeMs: expect.closeTo(1040, 6)
    });
  });

  it('finds the nearer of two lines', () => {
    const north = fixes.map((fix) => ({ ...fix, ...at(fix === fixes[0] ? 0 : 10, 8), timeMs: fix.timeMs + 5000 }));

    expect(pointOnLines([fixes, north], at(5, 5), toScreen)?.timeMs).toBeCloseTo(6050);
  });

  it('finds nothing more than 10 px from the line', () => {
    expect(pointOnLines([fixes], at(5, 11), toScreen)).toBeNull();
  });

  it('finds nothing across missing GPS, as no line is drawn there', () => {
    const gap = [...fixes, { ...at(40), timeMs: 5100 }];

    expect(pointOnLines([gap], at(25, 3), toScreen)).toBeNull();
  });
});

describe('traceAt', () => {
  const trace = [
    { lat: 42, lon: -84, timeMs: 1000 },
    { lat: 42.002, lon: -84.004, timeMs: 3000 },
    { lat: 42.003, lon: -84.004, timeMs: 4000 }
  ];

  it('places a time between two fixes on the straight line between them, as far along as the time is', () => {
    const at = traceAt(trace, 1500);

    expect(at?.lat).toBeCloseTo(42.0005, 9);
    expect(at?.lon).toBeCloseTo(-84.001, 9);
  });

  it("places a fix's own time on the fix", () => {
    expect(traceAt(trace, 3000)).toEqual({ lat: 42.002, lon: -84.004, gps: true });
    expect(traceAt(trace, 1000)).toEqual({ lat: 42, lon: -84, gps: true });
  });

  // A straight line across a dropout could put the car off the track, as across the infield
  it('places a time inside missing GPS where the car was last seen, and says so', () => {
    const dropout = [...trace, { lat: 42.01, lon: -84.01, timeMs: 14000 }, { lat: 42.011, lon: -84.01, timeMs: 15000 }];

    expect(traceAt(dropout, 10000)).toEqual({ lat: 42.003, lon: -84.004, gps: false });
  });

  it('places a time after the newest fix there too', () => {
    expect(traceAt(trace, 4001)).toEqual({ lat: 42.003, lon: -84.004, gps: false });
  });

  it('places nothing before the first fix, nor without fixes', () => {
    expect(traceAt(trace, 999)).toBeNull();
    expect(traceAt([], 1000)).toBeNull();
  });
});

describe('traceBetween', () => {
  // Whole degrees, so the ends come out exact
  const trace = [
    { lat: 40, lon: -84, timeMs: 1000 },
    { lat: 42, lon: -84, timeMs: 3000 },
    { lat: 43, lon: -84, timeMs: 4000 },
    { lat: 50, lon: -84, timeMs: 14000 },
    { lat: 51, lon: -84, timeMs: 15000 }
  ];

  it('cuts the trace between two times, its ends where the car was then, as a lap runs between two crossings', () => {
    expect(traceBetween(trace, 2000, 3500)).toEqual([
      { lat: 41, lon: -84, timeMs: 2000 },
      trace[1],
      { lat: 42.5, lon: -84, timeMs: 3500 }
    ]);
  });

  it('leaves out an end inside missing GPS, as the trace draws no line there', () => {
    expect(traceBetween(trace, 3500, 6000)).toEqual([{ lat: 42.5, lon: -84, timeMs: 3500 }, trace[2]]);
    expect(traceBetween(trace, 13_500, Infinity)).toEqual([trace[3], trace[4]]);
  });

  it('runs to the newest fix for the lap being driven', () => {
    expect(traceBetween(trace, 14500, Infinity)).toEqual([{ lat: 50.5, lon: -84, timeMs: 14500 }, trace[4]]);
  });
});
