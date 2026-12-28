import { lapTable } from './lap-timer.types';
import { TimedLap } from './types.utils';

/** A lap with the fields the table reads, and none measured along it */
const lap = (startMs: number, endMs: number): TimedLap => ({
  startMs,
  endMs,
  durationMs: endMs - startMs,
  energyWh: null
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
