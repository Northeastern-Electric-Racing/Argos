import { GeoJSONSource, LayerSpecification, Map as MapLibreMap, StyleSpecification } from 'maplibre-gl';
import Theme from 'src/services/theme.service';
import { DataValue } from './socket.utils';
import { Coordinate, Fix, TimingLine, Track } from './types.utils';

export const LINES = [
  { kind: 'start', field: 'startLine', color: Theme.battteryHigh, label: 'Start line' },
  { kind: 'finish', field: 'finishLine', color: Theme.accent, label: 'Finish line' }
] as const;
export type LineSpec = (typeof LINES)[number];
export const LINE_ENDS: (keyof TimingLine)[] = ['a', 'b'];

const toLngLat = (point: Coordinate): [number, number] => [point.lon, point.lat];

export const fromLngLat = ({ lng, lat }: { lng: number; lat: number }): Coordinate => ({ lat, lon: lng });

export const toFix = (point: DataValue): Fix => ({
  lat: parseFloat(point.values[0]),
  lon: parseFloat(point.values[1]),
  timeMs: Number(point.time)
});

// Fixes come 10 times a second. Any further apart than this, and the car's way between them is unknown: a straight line
// across would cut a corner or the infield. scylla leaves a lap untimed for as long a gap (DROPOUT_MS), if the car also
// moved over 10 m in it.
const MISSING_GPS_MS = 2_000;

/** Whether GPS is missing between the fix at `index` and the one before it */
const missingGpsBefore = (trace: Fix[], index: number) => trace[index].timeMs - trace[index - 1].timeMs > MISSING_GPS_MS;

export const traceGeoJson = (trace: Fix[]) => {
  const lines: [number, number][][] = [];
  trace.forEach((fix, index) => {
    if (index === 0 || missingGpsBefore(trace, index)) lines.push([]);
    lines.at(-1)?.push(toLngLat(fix));
  });
  return { type: 'Feature' as const, properties: {}, geometry: { type: 'MultiLineString' as const, coordinates: lines } };
};

/** The point, if there is one, with the properties its layer's paint reads */
export const pointGeoJson = (point: Coordinate | null, properties = {}) => ({
  type: 'FeatureCollection' as const,
  features: point
    ? [{ type: 'Feature' as const, properties, geometry: { type: 'Point' as const, coordinates: toLngLat(point) } }]
    : []
});

export const linesGeoJson = (track: Track | null) => ({
  type: 'FeatureCollection' as const,
  features: LINES.flatMap(({ kind, field }) => {
    const line = track?.[field];
    return line
      ? [
          {
            type: 'Feature' as const,
            properties: { kind },
            geometry: { type: 'LineString' as const, coordinates: [toLngLat(line.a), toLngLat(line.b)] }
          }
        ]
      : [];
  })
});

export const linePoints = (track: Track): Coordinate[] =>
  LINES.flatMap(({ field }) => {
    const line = track[field];
    return line ? [line.a, line.b] : [];
  });

export const draftLineGeoJson = (pendingEnd: Coordinate | null, cursor: Coordinate | null) => ({
  type: 'FeatureCollection' as const,
  features: pendingEnd
    ? [
        {
          type: 'Feature' as const,
          properties: {},
          geometry: { type: 'Point' as const, coordinates: toLngLat(pendingEnd) }
        },
        ...(cursor
          ? [
              {
                type: 'Feature' as const,
                properties: {},
                geometry: { type: 'LineString' as const, coordinates: [toLngLat(pendingEnd), toLngLat(cursor)] }
              }
            ]
          : [])
      ]
    : []
});

const EARTH_RADIUS_M = 6371000;
const HOVER_RADIUS_PX = 10;
const metresPerDegree = (EARTH_RADIUS_M * Math.PI) / 180;

const distanceMetres = (point: Coordinate, origin: Coordinate) =>
  Math.hypot(
    (point.lon - origin.lon) * Math.cos((origin.lat * Math.PI) / 180) * metresPerDegree,
    (point.lat - origin.lat) * metresPerDegree
  );

// Faster than the car goes, and how far a stopped car's GPS wanders between fixes
const MAX_SPEED_M_PER_S = 40;
const GPS_JITTER_M = 2;
// A shift this far out of the car's reach from the trace's last fix is a GPS jump. A smaller one can last as long, and
// skipping it whole would cost seconds of fixes to spare a few meters
const JUMP_M = 10;
// A fix this far ahead of the one before it has a bad clock, and would hold back every fix after it
const MAX_TIME_JUMP_MS = 60_000;

// How much further `to` is from `from` than the car could have come; negative if it could have
const outOfReachM = (from: Fix, to: Fix) =>
  distanceMetres(to, from) - (MAX_SPEED_M_PER_S * Math.max(to.timeMs - from.timeMs, 0)) / 1000;

/**
 * Whether `fix` can follow `previous`, the last received. scylla drops a GPS jump by the same limits (its `LiveRun`),
 * so the live trace has the fixes that the laps are timed on, and that a reload would show
 */
export const plausible = (previous: Fix, fix: Fix) =>
  fix.timeMs - previous.timeMs <= MAX_TIME_JUMP_MS && outOfReachM(previous, fix) <= GPS_JITTER_M;

/** Whether `fix` is a GPS jump away from the trace, whose last fix is `last` */
export const isJump = (last: Fix, fix: Fix) => outOfReachM(last, fix) > JUMP_M;

/**
 * Whether the trace, whose last fix is `last`, goes on to the newer `fix`: one that isn't in a GPS jump. In a jump that
 * lasts, `inJump`, each fix can follow the one before it. Past MISSING_GPS_MS the car may really be there, so the trace
 * goes on, with a gap.
 */
export const continues = (last: Fix, fix: Fix, inJump: boolean) =>
  !(inJump || isJump(last, fix)) || fix.timeMs - last.timeMs > MISSING_GPS_MS;

// A fix counts as driving only once the car is this far from the last one that did, as scylla measures laps: a parked
// car's GPS wanders, which would soon add up to kilometers
const MIN_MOVE_M = 5;

// How many fixes are drawn of where the car stands, 10 seconds of them: the rest only wander around it, and would slow
// down every redraw while it's parked
const STANDING_FIXES = 100;

/** The end of the trace: the last `metres` the car drove, and the first fixes of where it has stood since */
export const lastDriven = (trace: Fix[], metres: number): Fix[] => {
  let start = trace.length - 1;
  let counted = trace[start];
  let left = metres;
  // The last fix before it came to stand where it is now
  let stopped = -1;
  while (start > 0 && left > 0) {
    start--;
    const moved = distanceMetres(trace[start], counted);
    if (moved < MIN_MOVE_M) continue;
    if (stopped < 0) stopped = start;
    left -= moved;
    counted = trace[start];
  }
  return trace.slice(Math.max(start, 0), stopped + 1 + STANDING_FIXES);
};

/** The trace fix under the cursor, if one is drawn within a few pixels of it */
export const fixAt = <T extends Coordinate>(
  trace: T[],
  cursor: Coordinate,
  toScreen: (point: Coordinate) => { x: number; y: number }
): T | null => {
  const fix = trace.reduce<T | null>(
    (nearest, fix) => (!nearest || distanceMetres(fix, cursor) < distanceMetres(nearest, cursor) ? fix : nearest),
    null
  );
  if (!fix) return null;
  const [fixPx, cursorPx] = [toScreen(fix), toScreen(cursor)];
  return Math.hypot(fixPx.x - cursorPx.x, fixPx.y - cursorPx.y) <= HOVER_RADIUS_PX ? fix : null;
};

/** Fills one of the map's GeoJSON sources, if the map has loaded */
export const setOverlay = <S extends string>(
  map: MapLibreMap | undefined,
  source: S,
  data: Parameters<GeoJSONSource['setData']>[0]
) => map?.getSource<GeoJSONSource>(source)?.setData(data);

const BASEMAP_COLORS = {
  earth: '#1b1b1b',
  green: '#18211b',
  parking: '#262626',
  water: '#0f1b26',
  minorRoad: '#2f2f2f',
  majorRoad: '#3e3e3e',
  building: '#232323'
};
const GREEN_LANDUSE = ['park', 'forest', 'wood', 'grass', 'garden', 'golf_course', 'nature_reserve', 'playground'];

// Fill and line layers only: symbol layers would need font glyphs and sprites from the network.
const BASEMAP_LAYERS: LayerSpecification[] = [
  {
    id: 'earth',
    type: 'fill',
    source: 'basemap',
    'source-layer': 'earth',
    paint: { 'fill-color': BASEMAP_COLORS.earth }
  },
  {
    id: 'landuse',
    type: 'fill',
    source: 'basemap',
    'source-layer': 'landuse',
    filter: ['in', ['get', 'kind'], ['literal', ['parking', ...GREEN_LANDUSE]]],
    paint: {
      'fill-color': ['match', ['get', 'kind'], 'parking', BASEMAP_COLORS.parking, BASEMAP_COLORS.green]
    }
  },
  {
    id: 'water',
    type: 'fill',
    source: 'basemap',
    'source-layer': 'water',
    filter: ['==', ['geometry-type'], 'Polygon'],
    paint: { 'fill-color': BASEMAP_COLORS.water }
  },
  {
    id: 'roads',
    type: 'line',
    source: 'basemap',
    'source-layer': 'roads',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: {
      'line-color': [
        'match',
        ['get', 'kind'],
        ['highway', 'major_road'],
        BASEMAP_COLORS.majorRoad,
        BASEMAP_COLORS.minorRoad
      ],
      'line-width': ['match', ['get', 'kind'], 'highway', 4, 'major_road', 3, 'minor_road', 2, 1]
    }
  },
  {
    id: 'buildings',
    type: 'fill',
    source: 'basemap',
    'source-layer': 'buildings',
    paint: { 'fill-color': BASEMAP_COLORS.building }
  }
];

/** What a map page draws over the basemap: GeoJSON sources, empty until setOverlay fills them, and their style layers */
export type OverlayStyle<S extends string = string> = { sources: readonly S[]; layers: LayerSpecification[] };

// The basemap is fetched by utils/fetch-basemap.sh and built into the client, so the map needs no internet.
export const mapStyle = (overlays: OverlayStyle[]): StyleSpecification => ({
  version: 8,
  sources: {
    basemap: { type: 'vector', url: 'pmtiles:///assets/map/basemap.pmtiles' },
    ...Object.fromEntries(
      overlays.flatMap(({ sources }) =>
        sources.map((source) => [source, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } }])
      )
    )
  },
  layers: [
    { id: 'background', type: 'background', paint: { 'background-color': Theme.page } },
    ...BASEMAP_LAYERS,
    ...overlays.flatMap(({ layers }) => layers)
  ]
});
