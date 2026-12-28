import { lapTable } from './lap-timer.types';

describe('lapTable', () => {
  it('formats each lap against the best lap, newest first', () => {
    const table = lapTable([
      { startMs: 0, endMs: 72500, durationMs: 72500, energyWh: 14.23 },
      { startMs: 72500, endMs: 143000, durationMs: 70500, energyWh: 15.06 },
      { startMs: 143000, endMs: 214750, durationMs: 71750, energyWh: 13.97 }
    ]);

    expect(table).toEqual({
      best: '01:10.50',
      rows: [
        { number: 3, time: '01:11.75', deltaToBest: '+00:01.25', energy: '14.0 Wh', isBest: false },
        { number: 2, time: '01:10.50', deltaToBest: '±00:00.00', energy: '15.1 Wh', isBest: true },
        { number: 1, time: '01:12.50', deltaToBest: '+00:02.00', energy: '14.2 Wh', isBest: false }
      ]
    });
  });

  it('shows the energy regen gave back, and none for a lap with a gap in the data', () => {
    const table = lapTable([
      { startMs: 0, endMs: 72500, durationMs: 72500, energyWh: -2.34 },
      { startMs: 72500, endMs: 143000, durationMs: 70500, energyWh: -0.04 },
      { startMs: 143000, endMs: 214750, durationMs: 71750, energyWh: null }
    ]);

    expect(table?.rows.map((row) => row.energy)).toEqual(['—', '0.0 Wh', '-2.3 Wh']);
  });

  it('is null without laps', () => {
    expect(lapTable([])).toBeNull();
  });
});
