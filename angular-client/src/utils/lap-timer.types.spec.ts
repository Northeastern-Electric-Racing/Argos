import { formatDeltaMs, lapTable } from './lap-timer.types';
import { TimedLap } from './types.utils';

/** A lap with the fields the table reads, and none measured along it */
const lap = (startMs: number, endMs: number): TimedLap => ({
  startMs,
  endMs,
  durationMs: endMs - startMs,
  energyWh: null,
  distanceM: 0,
  maxPackTempC: null,
  profile: { stepM: 10, elapsedMs: [], energyWh: [], packTempC: [], speedKmh: [], hvPowerKw: [] },
  brakingPoints: [],
  socEndPct: null
});

describe('lapTable', () => {
  it('formats each lap against the best lap, newest first', () => {
    expect(lapTable([lap(0, 72500), lap(72500, 143000), lap(143000, 214750)])).toEqual([
      { number: 3, time: '01:11.75', deltaToBest: '+00:01.25', isBest: false },
      { number: 2, time: '01:10.50', deltaToBest: '±00:00.00', isBest: true },
      { number: 1, time: '01:12.50', deltaToBest: '+00:02.00', isBest: false }
    ]);
  });
});

describe('formatDeltaMs', () => {
  it('signs a difference, and shows one under the 10 ms it reads to as neither ahead nor behind', () => {
    expect([1250, -180, 10, -10, 9.9, -2, 0].map(formatDeltaMs)).toEqual([
      '+00:01.25',
      '-00:00.18',
      '+00:00.01',
      '-00:00.01',
      '±00:00.00',
      '±00:00.00',
      '±00:00.00'
    ]);
    expect(formatDeltaMs(null)).toBe('—');
  });
});
