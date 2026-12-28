import { BehaviorSubject } from 'rxjs';

export interface Node {
  name: string;
  nodes: BehaviorSubject<Node[]>;
  dataType: DataType;
  topicName: string;
}

export interface NodeWithVisibilityToggle extends Node {
  subnodesVisible: boolean;
}

/**
 * Frontend type of a DataType
 */
export type DataType = {
  name: string;
  unit: string;
};

export interface CarCommandRow {
  dataType: DataType;
  label: string;
}

export interface CarCommand {
  title: string;
  rows: CarCommandRow[];
}

/**
 * Frontend type of Scylla Settings
 */
export type ScyllaSettings = {
  data_upload_disabled: boolean;
  batch_upsert_time: number;
  ratelimit_mode: number;
  static_ratelimit_time: number;
  socket_discard_percent: number;
};

/**
 * Frontend type of a Run
 */
export type Run = {
  id: number;
  locationName: string;
  driverName: string;
  time: Date;
  notes: string;
};

export type Coordinate = {
  lat: number;
  lon: number;
};

export type Fix = Coordinate & { timeMs: number };

export type TimingLine = {
  a: Coordinate;
  b: Coordinate;
};

export type LineKind = 'start' | 'finish';

export type Track = {
  id: number;
  name: string;
  startLine: TimingLine | null;
  finishLine: TimingLine | null;
};

/** One lap sampled every `stepM` along it, as scylla measures it: index i is i × stepM from the start line */
export type LapProfile = {
  stepM: number;
  elapsedMs: number[];
  // Used since the lap's start, less regen; null from a gap in the motor controller's data on.
  energyWh: (number | null)[];
  packTempC: (number | null)[];
  // The speed there, and the newest HV power, which is negative under regen.
  speedKmh: (number | null)[];
  hvPowerKw: (number | null)[];
};

export type TimedLap = {
  startMs: number;
  endMs: number;
  durationMs: number;
  // The GPS dropped out in it, so its crossings and its time can be wrong. It's listed so the laps after it count it.
  untimed: boolean;
  // Through the motor controller, less regen; null while its data has a gap in the lap or doesn't yet cover it.
  energyWh: number | null;
  // Along the lap's GPS fixes, from crossing to crossing.
  distanceM: number;
  maxPackTempC: number | null;
  // The newest BMS state of charge at or before the lap's end, no older than 5 s.
  socEndPct: number | null;
};

/** What's drawn and compared of a completed lap, loaded once it's ticked */
export type LapDetail = {
  // Its GPS fixes, with the one either side, as a lap starts and ends between two
  path: Fix[];
  profile: LapProfile;
  // Where the car was as each braking began, by the front brake pressure; oldest first.
  brakingPoints: Fix[];
};

/** The lap being driven on a track: from its start crossing to the newest GPS fix */
export type LiveLap = {
  startMs: number;
  lastFixMs: number;
  // So far, as a completed lap's
  energyWh: number | null;
  distanceM: number;
  // The time so far less the best lap's at the same distance, or past the best lap's distance, less its whole time;
  // null in the first lap or once the lap is untimed.
  deltaBestMs: number | null;
  maxPackTempC: number | null;
  // The GPS dropped out in this lap, so it won't be timed, and its distance across the gap is a guess.
  untimed: boolean;
  // So far, as a completed lap's
  brakingPoints: Fix[];
  profile: LapProfile;
};

/** The lowest and highest of every sample in a track's completed laps, or null without any */
export type LapRanges = { speedKmh: [number, number] | null; hvPowerKw: [number, number] | null };

/** Each by track id */
export type RunLaps = {
  runId: number;
  laps: Record<number, TimedLap[]>;
  // Missing from an older scylla
  ranges?: Record<number, LapRanges>;
  live: Record<number, LiveLap>;
};

export type GraphData = {
  x: number;
  y: number;
};

interface GraphInfoBase {
  label: string;
}

export interface GraphInfo extends GraphInfoBase {
  data: GraphData[][];
}

// Used for both live and historical graphs,
// because the historical graph may also need to update
// from time to time in the future.
export interface ObservableGraphInfo extends GraphInfoBase {
  updates: BehaviorSubject<GraphData[][]>;
}

export type DoubleGraphData = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
};

export interface FaultData {
  node: string;
  name: string;
  occurredAt: Date;
  lastSeen: Date;
  expired: boolean;
  // Where the car was as it began: with `gps` false, in a GPS dropout, where it was last seen. Null from before the run's
  // first fix; missing from an older scylla, and on a chip fault, which the page reads from its own topic
  place?: (Coordinate & { gps: boolean }) | null;
}

export interface FaultNode {
  node: string;
  data: FaultData[];
}

export interface Timing {
  time: number;
  before: number;
  after: number;
}

export interface RuleNotification {
  id: string;
  topic: string;
  values: number[];
  time: string;
}
