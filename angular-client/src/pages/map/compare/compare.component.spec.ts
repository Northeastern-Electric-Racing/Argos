import { TestBed } from '@angular/core/testing';
import { FaultService } from 'src/services/fault.service';
import Storage from 'src/services/storage.service';
import { FaultData, LapProfile, LiveLap, TimedLap } from 'src/utils/types.utils';
import { MapPageService } from '../map-page.service';
import { fault, lap as completedLap, json, liveLap, pending, placed, settle, tick } from '../map.testing';
import CompareComponent from './compare.component';

const lap = (
  startMs: number,
  durationMs: number,
  energyWh: number | null,
  maxPackTempC: number | null,
  distanceM = 640
): TimedLap => completedLap(startMs, startMs + durationMs, { energyWh, distanceM, maxPackTempC });

/**
 * A lap's profile at a steady pace, using its energy evenly, with its pack warming to its hottest at 30% of the way
 * round and cooling after, so the hottest so far and the latest differ
 */
const profileOf = ({ durationMs, energyWh, distanceM, maxPackTempC }: TimedLap): LapProfile => {
  const along = Array.from({ length: Math.floor(distanceM / 10) + 1 }, (_, index) => (index * 10) / distanceM);
  return {
    stepM: 10,
    elapsedMs: along.map((fraction) => fraction * durationMs),
    energyWh: along.map((fraction) => (energyWh === null ? null : fraction * energyWh)),
    packTempC: along.map((fraction) => (maxPackTempC === null ? null : maxPackTempC - 3 * Math.abs(fraction - 0.3))),
    speedKmh: along.map(() => null),
    hvPowerKw: along.map(() => null)
  };
};

const lap1 = lap(1_000_000, 40_150, 174.0, 33.1);
const lap2 = lap(1_040_150, 39_680, 172.4, 35.3);
const lap3 = lap(1_079_830, 39_960, null, 34.0);

/** Lap 4 so far: 24.798 s in, 60% of the way round a 640 m lap, 990 ms behind lap 2, the best, there */
const live: LiveLap = {
  ...liveLap(lap3.endMs, lap3.endMs + 24_798, 104.9),
  distanceM: 384,
  deltaBestMs: 990,
  maxPackTempC: 35.6
};

/**
 * Compare on track 7, run 1, with `completed` laps, `ticked` ticked, `faults` in scylla's list and `driving` live, the
 * ticked laps `loaded` or not
 */
const setup = async (
  ticked: number[],
  faults: FaultData[] = [],
  driving: LiveLap = live,
  completed = [lap1, lap2, lap3],
  loaded = true
) => {
  vi.spyOn(window, 'fetch').mockImplementation((url) => {
    const lap = completed.find(({ startMs, endMs }) => String(url).endsWith(`/laps/1/${startMs}/${endMs}`));
    return lap && loaded ? Promise.resolve(json({ path: [], profile: profileOf(lap) })) : pending;
  });
  TestBed.configureTestingModule({ providers: [MapPageService] });
  const storage = TestBed.inject(Storage);
  storage.setCurrentRunId(1);
  storage.setTracks([placed]);
  storage.setLiveLaps({ runId: 1, laps: { 7: completed }, live: { 7: driving } });
  const page = TestBed.inject(MapPageService);
  page.selectedTrackId.set(7);
  tick(page, ticked);
  const fixture = TestBed.createComponent(CompareComponent);
  fixture.detectChanges();
  TestBed.inject(FaultService).addFault(faults);
  await settle();
  fixture.detectChanges();
  const rows = () =>
    ([...fixture.nativeElement.querySelectorAll('tr')] as HTMLTableRowElement[]).map((row) =>
      [...row.cells].map((cell) => cell.textContent?.replace(/\s+/g, ' ').trim())
    );
  const cell = (row: number, column: number) =>
    (fixture.nativeElement.querySelectorAll('tr')[row] as HTMLTableRowElement).cells[column];
  return { page, fixture, rows, cell };
};

const blank = (header: string) => [
  [header, '', '', ''],
  ['Time', '', '', ''],
  ['Energy', '', '', ''],
  ['Wh/km', '', '', ''],
  ['Avg power', '', '', ''],
  ['Max pack °C', '', '', ''],
  ['Faults', '', '', '']
];

describe('CompareComponent', () => {
  it('asks for two laps while none is ticked, with its six rows named and their values blank', async () => {
    expect((await setup([])).rows()).toEqual(blank('Tick two laps to compare.'));
  });

  it('asks for one more lap while one is ticked', async () => {
    expect((await setup([lap2.startMs])).rows()).toEqual(blank('Tick a lap to compare.'));
  });

  it("leaves out a tick on a lap this run doesn't have", async () => {
    expect((await setup([lap2.startMs, 5])).rows()).toEqual(blank('Tick a lap to compare.'));
  });

  it('compares two completed laps whole, the newer first, then the older and the newer less the older', async () => {
    const { rows } = await setup(
      [lap1.startMs, lap2.startMs],
      [fault('Critical/Cell_open_wire', lap1.startMs + 16_000), fault('Critical/Cell_open_wire', lap2.endMs)]
    );

    expect(rows()).toEqual([
      ['Whole lap', 'Lap 2', 'Lap 1', 'Δ 2 − 1'],
      ['Time', '00:39.68', '00:40.15', '-00:00.47'],
      ['Energy', '172.4 Wh', '174.0 Wh', '-1.6 Wh'],
      ['Wh/km', '269', '272', '-3'],
      ['Avg power', '15.6 kW', '15.6 kW', '±0.0 kW'],
      ['Max pack °C', '35.3°', '33.1°', '+2.2°'],
      ['Faults', '0', '1', '-1']
    ]);
  });

  it('marks the newer lap with a solid swatch and the older with a dashed one, as the map draws them', async () => {
    const { cell } = await setup([lap1.startMs, lap2.startMs]);

    expect(cell(0, 1).querySelector('[data-swatch]')?.getAttribute('data-swatch')).toBe('focus');
    expect(cell(0, 2).querySelector('[data-swatch]')?.getAttribute('data-swatch')).toBe('ghost');
  });

  it('shows a gap in a lap\'s energy as "—", explained on hover, in Energy and the rows from it', async () => {
    const { rows, cell } = await setup([lap2.startMs, lap3.startMs]);

    expect(rows().slice(2, 5)).toEqual([
      ['Energy', '—', '172.4 Wh', '—'],
      ['Wh/km', '—', '269', '—'],
      ['Avg power', '—', '15.6 kW', '—']
    ]);
    expect([2, 3, 4].map((row) => cell(row, 1).title)).toEqual(Array(3).fill('No energy data for part of this lap.'));
    expect(cell(2, 2).title).toBe('');
  });

  it('compares the live lap so far with a past lap up to the same distance from the start line', async () => {
    const { rows } = await setup(
      [lap2.startMs, live.startMs],
      [fault('Critical/Cell_open_wire', live.startMs + 3000), fault('Critical/Cell_open_wire', lap2.startMs + 30_000)]
    );

    // lap 2 at 384 m: 60% of its time and energy, its hottest so far 30% round, and none of its fault yet
    expect(rows()).toEqual([
      ['To 0.38 km · 60%', 'Lap 4 (live)', 'Lap 2', 'Δ 4 − 2'],
      ['Time', '00:24.79', '00:23.80', '+00:00.99'],
      ['Energy', '104.9 Wh', '103.4 Wh', '+1.5 Wh'],
      ['Wh/km', '273', '269', '+4'],
      ['Avg power', '15.2 kW', '15.6 kW', '-0.4 kW'],
      ['Max pack °C', '35.6°', '35.3°', '+0.3°'],
      ['Faults', '1', '0', '+1']
    ]);
  });

  // As lap_profile_test reads a lap 45 m long in 4.5 s, sampled every 10 m to 40 m
  it.each([
    [15, '00:01.50'],
    [42.5, '00:04.25'],
    [45, '00:04.50']
  ])('reads a past lap at %s m between its samples, and past the last toward its end', async (distanceM, time) => {
    const short = lap(1_000_000, 4500, 4.5, 30, 45);
    const { rows } = await setup([short.startMs, short.endMs], [], { ...live, startMs: short.endMs, distanceM }, [short]);

    expect(rows()[1][2]).toBe(time);
  });

  it('compares the live lap to no part of a past lap until that has loaded', async () => {
    const { rows, cell } = await setup([lap2.startMs, live.startMs], [], live, [lap1, lap2, lap3], false);

    expect(rows().slice(0, 3)).toEqual([
      ['To 0.38 km · 60%', 'Lap 4 (live)', 'Lap 2', 'Δ 4 − 2'],
      ['Time', '00:24.79', '—', '—'],
      ['Energy', '104.9 Wh', '—', '—']
    ]);
    expect([2, 3].map((column) => cell(2, column).title)).toEqual(Array(2).fill("The past lap hasn't loaded yet."));
  });

  it('reads the past lap whole once the live lap has gone further', async () => {
    const { rows } = await setup([lap2.startMs, live.startMs], [], {
      ...live,
      distanceM: 650,
      lastFixMs: live.startMs + 41_000
    });

    expect(rows()[0][0]).toBe('To 0.65 km · 100%');
    expect(rows()[1]).toEqual(['Time', '00:41.00', '00:39.68', '+00:01.32']);
  });

  it("shows no Wh/km or Avg power on the live lap's first update, without calling it a gap in the data", async () => {
    const { rows, cell } = await setup([lap2.startMs, live.startMs], [], {
      ...live,
      lastFixMs: live.startMs,
      energyWh: 0,
      distanceM: 0
    });

    expect(rows().slice(2, 5)).toEqual([
      ['Energy', '0.0 Wh', '0.0 Wh', '±0.0 Wh'],
      ['Wh/km', '—', '—', '—'],
      ['Avg power', '—', '—', '—']
    ]);
    expect([3, 4].flatMap((row) => [1, 2, 3].map((column) => cell(row, column).title))).toEqual(Array(6).fill(''));
  });

  it('compares nothing to the past lap once the live lap is untimed, as its distance across the GPS gap is a guess', async () => {
    const { rows, cell } = await setup([lap2.startMs, live.startMs], [], { ...live, deltaBestMs: null, untimed: true });

    expect(rows()[1]).toEqual(['Time', '00:24.79', '—', '—']);
    expect(
      rows()
        .slice(1)
        .every(([, , past, delta]) => past === '—' && delta === '—')
    ).toBe(true);
    expect([2, 3].map((column) => cell(1, column).title)).toEqual(Array(2).fill('No GPS for part of this lap.'));
  });

  describe('while GPS is stale', () => {
    // The browser's clock: no fix reaches these pages, so GPS goes stale 2 s after each opens
    beforeEach(() => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] }));
    afterEach(() => vi.useRealTimers());

    /** Compare with `ticked` ticked, once GPS has been gone for longer than it may be */
    const stale = async (ticked: number[]) => {
      const view = await setup(ticked);
      vi.advanceTimersByTime(2250);
      view.fixture.detectChanges();
      return view;
    };

    it('marks the live column and the Δ stale, to gray them, as both stop with the car', async () => {
      const { cell } = await stale([lap2.startMs, live.startMs]);

      expect([1, 2, 3].map((column) => cell(1, column).hasAttribute('data-stale'))).toEqual([true, false, true]);
    });

    it("doesn't mark two completed laps", async () => {
      const { cell } = await stale([lap1.startMs, lap2.startMs]);

      expect([1, 2, 3].map((column) => cell(1, column).hasAttribute('data-stale'))).toEqual([false, false, false]);
    });
  });
});
