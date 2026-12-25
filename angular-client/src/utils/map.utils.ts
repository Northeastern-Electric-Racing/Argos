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

/**
 * A trace as one line, gaps and all, for a line-gradient: along a line in several parts, MapLibre measures each part
 * from its own start. traceGeoJson leaves a GPS gap out; here gradientStops clears it instead.
 */
export const lineGeoJson = (trace: Fix[]) => ({
  type: 'Feature' as const,
  properties: {},
  geometry: { type: 'LineString' as const, coordinates: trace.map(toLngLat) }
});

// The share of the line's length over which a GPS gap's ends fade to clear: too short to see
const GAP_EDGE = 1e-6;
const CLEAR = 'rgba(0, 0, 0, 0)';

/**
 * The stops of a line-gradient along lineGeoJson's line, as MapLibre takes them: how far along the line (0 to 1) then a
 * color, for each fix, and clear across a GPS gap. They must rise, so a fix no further along than the last (a car
 * standing still) adds none. None for a line with no length.
 */
export const gradientStops = (trace: Fix[], color: (fix: Fix) => string): (number | string)[] => {
  const along = [0];
  trace.slice(1).forEach((fix, index) => along.push(along[index] + distanceMetres(fix, trace[index])));
  const length = along[along.length - 1];
  if (!length) return [];
  const stops: (number | string)[] = [];
  let last = -Infinity;
  const stop = (at: number, css: string) => {
    if (at <= last) return;
    stops.push(at, css);
    last = at;
  };
  trace.forEach((fix, index) => {
    if (index > 0 && missingGpsBefore(trace, index)) {
      stop(along[index - 1] / length + GAP_EDGE, CLEAR);
      stop(along[index] / length - GAP_EDGE, CLEAR);
    }
    stop(along[index] / length, color(fix));
  });
  return stops;
};

/** The points, each with the properties their layer's paint reads */
export const pointsGeoJson = (points: Coordinate[], properties = {}) => ({
  type: 'FeatureCollection' as const,
  features: points.map((point) => ({
    type: 'Feature' as const,
    properties,
    geometry: { type: 'Point' as const, coordinates: toLngLat(point) }
  }))
});

/** The point, if there is one, with the properties its layer's paint reads */
export const pointGeoJson = (point: Coordinate | null, properties = {}) => pointsGeoJson(point ? [point] : [], properties);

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

type ToScreen = (point: Coordinate) => { x: number; y: number };

/** Metres east and north of `origin` */
const metresFrom = (point: Coordinate, origin: Coordinate) => [
  (point.lon - origin.lon) * Math.cos((origin.lat * Math.PI) / 180) * metresPerDegree,
  (point.lat - origin.lat) * metresPerDegree
];

const distanceMetres = (point: Coordinate, origin: Coordinate) => Math.hypot(...metresFrom(point, origin));

// Faster than the car goes, and how far a stopped car's GPS wanders between fixes
const MAX_SPEED_M_PER_S = 40;
const GPS_JITTER_M = 2;
// A fix this far out of the car's reach from the trace's last is in a GPS jump. A smaller shift stays out of a fast car's
// reach for as long, and skipping it would cost seconds of fixes to spare a few meters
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

/**
 * Whether the trace, whose last fix is `last`, goes on to `fix`: a newer one that isn't a GPS jump away. In a jump that
 * lasts, each fix can follow the one before it but not the car's last place. Past MISSING_GPS_MS the car may really be
 * there, so the trace goes on, with a gap.
 */
export const continues = (last: Fix, fix: Fix) =>
  fix.timeMs > last.timeMs && (outOfReachM(last, fix) <= JUMP_M || fix.timeMs - last.timeMs > MISSING_GPS_MS);

/** Whether `point` is drawn within a few pixels of the cursor */
const underCursor = (point: Coordinate, cursor: Coordinate, toScreen: ToScreen) => {
  const [pointPx, cursorPx] = [toScreen(point), toScreen(cursor)];
  return Math.hypot(pointPx.x - cursorPx.x, pointPx.y - cursorPx.y) <= HOVER_RADIUS_PX;
};

// A fix counts as driving only once the car is this far from the last one that did, as scylla measures laps: a parked
// car's GPS wanders, which would soon add up to kilometers
const MIN_MOVE_M = 5;

// How many fixes are drawn of where the car stands, 10 seconds of them: the rest only wander around it, and hours of
// them, as in the pits, would slow down every redraw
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
export const fixAt = <T extends Coordinate>(trace: T[], cursor: Coordinate, toScreen: ToScreen): T | null => {
  const fix = trace.reduce<T | null>(
    (nearest, fix) => (!nearest || distanceMetres(fix, cursor) < distanceMetres(nearest, cursor) ? fix : nearest),
    null
  );
  return fix && underCursor(fix, cursor, toScreen) ? fix : null;
};

/**
 * The point on the lines nearest the cursor, if it's drawn within a few pixels of it: between two fixes, its time as
 * far between theirs. None in a GPS gap, where no line is drawn.
 */
export const pointOnLines = (lines: Fix[][], cursor: Coordinate, toScreen: ToScreen): Fix | null => {
  let nearest: { fix: Fix; metres: number } | null = null;
  for (const line of lines)
    for (let index = 1; index < line.length; index++) {
      if (missingGpsBefore(line, index)) continue;
      const [from, to] = [line[index - 1], line[index]];
      const [[fromX, fromY], [toX, toY]] = [metresFrom(from, cursor), metresFrom(to, cursor)];
      const [stepX, stepY] = [toX - fromX, toY - fromY];
      // How far from `from` to `to` the point nearest the cursor is, from 0 to 1
      const along = Math.min(Math.max(-(fromX * stepX + fromY * stepY) / (stepX ** 2 + stepY ** 2 || 1), 0), 1);
      const metres = Math.hypot(fromX + along * stepX, fromY + along * stepY);
      if (nearest && metres >= nearest.metres) continue;
      const between = (start: number, end: number) => start + (end - start) * along;
      nearest = {
        metres,
        fix: { lat: between(from.lat, to.lat), lon: between(from.lon, to.lon), timeMs: between(from.timeMs, to.timeMs) }
      };
    }
  return nearest && underCursor(nearest.fix, cursor, toScreen) ? nearest.fix : null;
};

/** The index of the trace's first fix after `timeMs`: a binary search, as an hour's trace holds 36,000 fixes */
const firstAfter = (trace: Fix[], timeMs: number) => {
  let [low, high] = [0, trace.length];
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (trace[middle].timeMs <= timeMs) low = middle + 1;
    else high = middle;
  }
  return low;
};

/**
 * Where the car was at `timeMs`, from a trace in time order: on the straight line between the fixes either side, as far
 * along as the time is. In a GPS gap, where the trace draws no line, or after the newest fix, it's where the car was last
 * seen, with `gps` false. Nothing before the first fix
 */
export const traceAt = (trace: Fix[], timeMs: number): (Coordinate & { gps: boolean }) | null => {
  const index = firstAfter(trace, timeMs);
  const [before, after] = [trace[index - 1], trace[index]];
  if (!before) return null;
  if (before.timeMs === timeMs) return { lat: before.lat, lon: before.lon, gps: true };
  if (!after || missingGpsBefore(trace, index)) return { lat: before.lat, lon: before.lon, gps: false };
  const along = (timeMs - before.timeMs) / (after.timeMs - before.timeMs);
  return {
    lat: before.lat + (after.lat - before.lat) * along,
    lon: before.lon + (after.lon - before.lon) * along,
    gps: true
  };
};

/**
 * The trace from `fromMs` to `toMs`, its ends where the car was then, as a lap starts and ends between two fixes; an end
 * in a GPS gap is left out
 */
export const traceBetween = (trace: Fix[], fromMs: number, toMs: number): Fix[] => {
  const end = (timeMs: number): Fix[] => {
    const at = traceAt(trace, timeMs);
    return at?.gps ? [{ lat: at.lat, lon: at.lon, timeMs }] : [];
  };
  return [...end(fromMs), ...trace.slice(firstAfter(trace, fromMs), firstAfter(trace, toMs)), ...end(toMs)];
};

/** Whether two sets of lines run through the same points: checked on every fix, so cheaper than comparing their JSON */
export const sameLines = (left: Fix[][], right: Fix[][]) =>
  left.length === right.length &&
  left.every(
    (line, index) =>
      line.length === right[index].length &&
      line.every(({ lat, lon, timeMs }, at) => {
        const other = right[index][at];
        return lat === other.lat && lon === other.lon && timeMs === other.timeMs;
      })
  );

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

/**
 * What a map page draws over the basemap: GeoJSON sources, empty until setOverlay fills them, and their style layers.
 * `lineMetrics` names the source whose lines are measured, how far along each point is, which a line-gradient needs. It
 * keeps every point of them (tolerance 0): a gradient's colors are placed by the whole line's length, and MapLibre would
 * otherwise drop the wander of a stopped car's GPS, which sets the colors after a stop many meters off.
 */
export type OverlayStyle<S extends string = string> = {
  sources: readonly S[];
  layers: LayerSpecification[];
  lineMetrics?: S;
};

// The basemap is fetched by utils/fetch-basemap.sh and built into the client, so the map needs no internet.
export const mapStyle = (overlays: OverlayStyle[]): StyleSpecification => ({
  version: 8,
  sources: {
    basemap: { type: 'vector', url: 'pmtiles:///assets/map/basemap.pmtiles' },
    ...Object.fromEntries(
      overlays.flatMap(({ sources, lineMetrics }) =>
        sources.map((source) => [
          source,
          {
            type: 'geojson',
            data: { type: 'FeatureCollection', features: [] },
            ...(source === lineMetrics && { lineMetrics: true, tolerance: 0 })
          }
        ])
      )
    )
  },
  layers: [
    { id: 'background', type: 'background', paint: { 'background-color': Theme.page } },
    ...BASEMAP_LAYERS,
    ...overlays.flatMap(({ layers }) => layers)
  ]
});
