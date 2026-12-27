import { FaultData, Fix, LapDetail, LapProfile, LiveLap, TimedLap, Track } from 'src/utils/types.utils';
import { ColumnChoice, OPTIONAL_COLUMNS, OptionalColumn } from './laps-columns';
import { MapPageService } from './map-page.service';

/**
 * Fixtures for the map page's specs: tracks with and without a start line, completed laps, a lap being driven, the car's
 * GPS fixes, a fault, the laps table's columns, a column's drag, and fetch responses (a JSON body, a failure, one that
 * never comes) for the page's requests to scylla.
 */
export const track = (id: number, name = 'Track'): Track => ({ id, name, startLine: null, finishLine: null });
export const placed: Track = { ...track(7), startLine: { a: { lat: 42, lon: -84 }, b: { lat: 42.001, lon: -84 } } };
/** The profile of a lap under 10 m long: only its start */
const startProfile: LapProfile = {
  stepM: 10,
  elapsedMs: [0],
  energyWh: [0],
  packTempC: [null],
  speedKmh: [null],
  hvPowerKw: [null]
};
/** A completed lap from `startMs` to `endMs`, with `more` of its measures */
export const lap = (startMs: number, endMs: number, more: Partial<TimedLap> = {}): TimedLap => ({
  startMs,
  endMs,
  durationMs: endMs - startMs,
  untimed: false,
  energyWh: 14.23,
  distanceM: 5,
  maxPackTempC: null,
  socEndPct: null,
  ...more
});
export const laps: TimedLap[] = [lap(0, 72500)];
/** The lap being driven since `startMs`, as of a fix at `lastFixMs` */
export const liveLap = (startMs: number, lastFixMs: number, energyWh: number | null = 104.94): LiveLap => ({
  startMs,
  lastFixMs,
  energyWh,
  distanceM: 0,
  deltaBestMs: null,
  maxPackTempC: null,
  untimed: false,
  brakingPoints: [],
  profile: startProfile
});
/** The car `second`s into the run, heading north the same way each second */
export const fix = (second: number): Fix => ({ lat: 42 + second / 10_000, lon: -84, timeMs: second * 1000 });
/** What scylla answers for a ticked lap along `path` */
export const lapDetail = (path: Fix[] = []): LapDetail => ({ path, profile: startProfile, brakingPoints: [] });
/** A completed lap with what scylla sends of it only once it's ticked */
export type DrivenLap = TimedLap & Partial<LapDetail>;
/** scylla's answers for run 1's `laps`, as the page asks for each once it's ticked; anything else it asks for never comes */
export const answerLaps = (laps: DrivenLap[]) => (url: string) => {
  const lap = laps.find(({ startMs, endMs }) => url.endsWith(`/laps/1/${startMs}/${endMs}`));
  return lap ? Promise.resolve(json({ ...lapDetail(), ...lap })) : pending;
};
/** A GPS fix as the socket sends it */
export const liveFix = (lat: number, timeMs: number) => ({
  values: [String(lat), '-84'],
  time: String(timeMs),
  unit: 'deg'
});
/**
 * A BMS fault that began at `occurredAtMs`, with the car then 0.0001° further north each second from 42° at 1 s, and was
 * seen for 2.1 s before it expired, unless `more` says otherwise; scylla names the nodes Bms, Dti, Mpu and Charger
 */
export const fault = (name: string, occurredAtMs: number, more: Partial<FaultData> = {}): FaultData => ({
  node: 'Bms',
  name,
  occurredAt: new Date(occurredAtMs),
  lastSeen: new Date(occurredAtMs + 2100),
  expired: true,
  place: { lat: 42 + (occurredAtMs - 1000) / 10_000_000, lon: -84, gps: true },
  ...more
});

/** Ticks the laps that start at `starts`, in that order, and unticks any others */
export const tick = (page: MapPageService, starts: number[]) =>
  [...page.ticked(), ...starts].forEach((startMs) => page.toggleTick(startMs));

/** The laps table's columns in the order they start in, with only `shown` shown */
export const showing = (...shown: OptionalColumn[]): ColumnChoice[] =>
  OPTIONAL_COLUMNS.map((id) => ({ id, shown: shown.includes(id) }));

/**
 * What the browser sends as `from` is dragged onto `onto`, up to letting go of it there, or outside anything that takes
 * it. The test DOM has no DragEvent.
 */
export const drag = (from: Element, onto: Element) => {
  const send = (on: Element, type: string) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true });
    on.dispatchEvent(event);
    return event.defaultPrevented;
  };
  send(from, 'dragstart');
  const taken = send(onto, 'dragover');
  return {
    drop: () => {
      if (taken) send(onto, 'drop');
      send(from, 'dragend');
    }
  };
};

/** An element's text as a screen reader reads it, without its icons, whose text is their names */
export const textOf = (element: Element) => {
  const read = element.cloneNode(true) as Element;
  read.querySelectorAll('ui-icon').forEach((icon) => icon.remove());
  return read.textContent?.trim();
};

export const json = (body: unknown) => ({ ok: true, json: () => Promise.resolve(body) }) as Response;
export const failed = { ok: false, text: () => Promise.resolve('Down') } as Response;
export const pending = new Promise<Response>(() => undefined);
/** Lets the page's pending promises (a response, its toast) run */
export const settle = () => new Promise((resolve) => setTimeout(resolve));
