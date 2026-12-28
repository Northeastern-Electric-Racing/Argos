import { TimedLap } from './types.utils';

const pad2 = (n: number) => n.toString().padStart(2, '0');

export const formatMs = (ms: number): string => {
  if (!isFinite(ms) || ms < 0) ms = 0;
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const centiseconds = Math.floor((ms % 1000) / 10);
  const msPart = `${pad2(seconds)}.${pad2(centiseconds)}`;
  return hours > 0 ? `${hours}:${pad2(minutes)}:${msPart}` : `${pad2(minutes)}:${msPart}`;
};

export const formatDeltaMs = (deltaMs: number | null): string => {
  if (deltaMs === null || deltaMs === undefined || isNaN(deltaMs)) return '—';
  // formatMs reads to the hundredth, so a difference under 10 ms would read as a signed zero
  if (Math.abs(deltaMs) < 10) return `±${formatMs(0)}`;
  const sign = deltaMs > 0 ? '+' : '-';
  return `${sign}${formatMs(Math.abs(deltaMs))}`;
};

/** A number to `digits` places. One that rounds to zero has no minus sign: `|| 0` turns -0 into 0 */
export const fixed = (value: number, digits: number) =>
  (Math.round(value * 10 ** digits) / 10 ** digits || 0).toFixed(digits);

// Negative where regen gave back more than the lap used
export const formatWh = (wh: number) => `${fixed(wh, 1)} Wh`;

/** A difference signed as formatDeltaMs signs one: + or -, or ± where it rounds to zero */
export const signed = (digits: number, unit: string) => (delta: number) => {
  const size = fixed(Math.abs(delta), digits);
  return `${Number(size) === 0 ? '±' : delta > 0 ? '+' : '-'}${size}${unit}`;
};

/** A completed lap's time, or that it lost GPS and has none */
export const formatLapTime = (lap: TimedLap) => (lap.untimed ? 'GPS lost' : formatMs(lap.durationMs));

export const lapTable = (laps: TimedLap[]) => {
  const bestMs = Math.min(...laps.filter((lap) => !lap.untimed).map((lap) => lap.durationMs));
  return laps
    .map((lap, index) => ({
      number: index + 1,
      time: formatLapTime(lap),
      deltaToBest: formatDeltaMs(lap.untimed ? null : lap.durationMs - bestMs),
      isBest: !lap.untimed && lap.durationMs === bestMs
    }))
    .reverse();
};
