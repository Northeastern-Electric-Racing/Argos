import { Subject } from 'rxjs';

/**
 * The storage system for timer data received from the server
 */
export type TimerStorageMap = Map<string, Subject<TimerData>>;

/**
 * The value of a data point
 */
export type DataValue = {
  values: string[];
  time: string;
  unit: string;
};

/**
 * How the server downsampled the points of a run data response
 */
export type DownsamplingInfo = {
  isDownsampled: boolean;
  samplingRate: number;
  originalCount: number;
  returnedCount: number;
};

/**
 * The response of the run data endpoint: a data type's points in one run,
 * with the downsampling applied to them
 */
export type RunData = {
  downsampling: DownsamplingInfo;
  points: DataValue[];
};

/**
 * The format of a message sent from the server
 */
export type ServerData = {
  runId: number;
  name: string;
  unit: string;
  values: string[];
  timestamp: number;
};

/**
 * The format of a timer data message sent from the server
 */
export type TimerData = {
  topic: string;
  last_change: number;
  last_value: number;
  total_time_per_value_map: Record<string, { start_time: number; end_time: number }[]>;
};
