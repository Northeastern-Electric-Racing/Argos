import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FaultService } from 'src/services/fault.service';
import Storage from 'src/services/storage.service';
import { topics } from 'src/utils/topic.utils';
import { LiveLap, TimedLap } from 'src/utils/types.utils';
import { OptionalColumn } from '../laps-columns';
import { MapPageService } from '../map-page.service';
import { drag, fault, lap as completedLap, liveLap, pending, placed, showing, textOf } from '../map.testing';
import LapsTableComponent from './laps-table.component';

const lap = (startMs: number, durationMs: number, energyWh: number | null = 14.23): TimedLap =>
  completedLap(startMs, startMs + durationMs, { energyWh });

/** The laps table on a map page with track 7 selected, where run 1 has `laps` and `live` on it */
const setup = (laps: TimedLap[], live: LiveLap | null = null) => {
  vi.spyOn(window, 'fetch').mockImplementation(() => pending);
  TestBed.configureTestingModule({ providers: [MapPageService] });
  const storage = TestBed.inject(Storage);
  storage.setCurrentRunId(1);
  storage.setTracks([placed]);
  const page = TestBed.inject(MapPageService);
  page.selectedTrackId.set(7);
  const fixture = TestBed.createComponent(LapsTableComponent);
  /** scylla's next resend of the run's laps */
  const send = (laps: TimedLap[], live: LiveLap | null = null) => {
    storage.setLiveLaps({ runId: 1, laps: { 7: laps }, live: live ? { 7: live } : {} });
    fixture.detectChanges();
  };
  send(laps, live);
  /** Each row's cells' text, top to bottom, as a screen reader reads it: without its icons */
  const rows = () =>
    [...fixture.nativeElement.querySelectorAll('tbody tr')].map((row: HTMLTableRowElement) => [...row.cells].map(textOf));
  const liveRow = () => fixture.nativeElement.querySelector('tbody tr') as HTMLTableRowElement;
  /** Each row's checkbox, top to bottom, and which are ticked and which can't be */
  const boxes = () => [...fixture.nativeElement.querySelectorAll('tbody input[type="checkbox"]')] as HTMLInputElement[];
  const ticked = () => boxes().map((box) => box.checked);
  const disabled = () => boxes().map((box) => box.disabled);
  /** Ticks or unticks the box of the row `index` from the top */
  const tick = (index: number) => {
    boxes()[index].click();
    fixture.detectChanges();
  };
  /** Each row's swatch, the line it's drawn with on the map, while two laps are ticked */
  const swatches = () =>
    [...fixture.nativeElement.querySelectorAll('tbody tr')].map(
      (row: HTMLTableRowElement) => row.cells[0].querySelector('[role="img"]')?.getAttribute('aria-label') ?? null
    );
  /** The browser's clock moves on `ms` */
  const wait = (ms: number) => {
    vi.advanceTimersByTime(ms);
    fixture.detectChanges();
  };
  /** The column titles, as a screen reader reads them */
  const titles = (): (string | undefined)[] => [...fixture.nativeElement.querySelectorAll('th')].map(textOf);
  return { storage, page, fixture, send, rows, liveRow, wait, boxes, ticked, disabled, tick, swatches, titles };
};

describe('LapsTableComponent', () => {
  it("shows each lap's energy beside its times, updating as scylla sends it", () => {
    const { send, rows, titles } = setup([lap(0, 72500, null)]);

    expect(titles()).toEqual(['Show', '#', 'Time', 'Energy', 'Δ best']);
    expect(rows()).toEqual([['', '1', '01:12.50', '—', 'Best lap 00:00.00']]);

    send([lap(0, 72500)]);

    expect(rows()[0][3]).toBe('14.2 Wh');
  });

  it('lists the newest lap first, with each gap to the best', () => {
    const { rows } = setup([lap(0, 41_000), lap(41_000, 40_000), lap(81_000, 40_500)]);

    expect(rows().map((row) => row[1])).toEqual(['3', '2', '1']);
    expect(rows().map((row) => row[4])).toEqual(['+00:00.50', 'Best lap 00:00.00', '+00:01.00']);
  });

  it('colors only the best lap and the live lap: green for the best or while ahead of it, red while behind', () => {
    const live = (deltaBestMs: number | null) => ({ ...liveLap(81_000, 90_000), deltaBestMs });
    const { send, fixture } = setup([lap(0, 40_000), lap(40_000, 41_000)], live(-180));
    const tones = () =>
      [...fixture.nativeElement.querySelectorAll('tbody tr')].map(
        (row: HTMLTableRowElement) => row.cells[4].dataset['tone']
      );

    expect(tones()).toEqual(['good', 'plain', 'good']);

    send([lap(0, 40_000), lap(40_000, 41_000)], live(120));
    expect(tones()[0]).toBe('bad');

    // none yet, then one too small to read
    for (const gap of [null, 4]) {
      send([lap(0, 40_000), lap(40_000, 41_000)], live(gap));
      expect(tones()[0]).toBe('plain');
    }
  });

  it('explains a data gap on hover', () => {
    const { fixture } = setup([lap(0, 41_000, null), lap(41_000, 40_000)], liveLap(81_000, 90_000, null));
    const titles = [...fixture.nativeElement.querySelectorAll('tbody tr')].map((row: HTMLTableRowElement) =>
      row.cells[3].getAttribute('title')
    );

    expect(titles).toEqual(['No energy data for part of this lap.', null, 'No energy data for part of this lap.']);
  });

  describe('a lap that lost GPS', () => {
    // the shortest, as when a missed crossing cuts it short
    const lostGps = { ...lap(40_000, 30_000), untimed: true };
    const laps = [lap(0, 40_000), lostGps, lap(70_000, 41_000)];

    it("keeps its number, so the laps after it keep theirs, with no values, and isn't the best", () => {
      const { page, fixture, rows } = setup(laps, liveLap(111_000, 111_500));
      page.columns.set(showing('energy', 'delta', 'faults'));
      fixture.detectChanges();

      expect(rows().slice(1)).toEqual([
        ['', '3', '00:41.00', '14.2 Wh', '+00:01.00', '0'],
        ['', '2', 'GPS lost', '—', '—', '—'],
        ['', '1', '00:40.00', '14.2 Wh', 'Best lap 00:00.00', '0']
      ]);
      expect(rows()[0][1]).toContain('4');
      expect(fixture.nativeElement.querySelectorAll('tbody tr')[2].cells[3].title).toBe('No GPS for part of this lap.');
    });

    it("can't be ticked, and passes on the tick it had as the live lap", () => {
      const { send, tick, ticked, disabled } = setup([laps[0]], liveLap(40_000, 50_000));
      tick(1);
      expect(ticked()).toEqual([true, true]);

      send(laps.slice(0, 2), liveLap(70_000, 71_000));

      expect(ticked()).toEqual([true, false, true]);
      expect(disabled()).toEqual([false, true, false]);
    });

    it('sorts last both ways, but by # in its place', () => {
      const { page, fixture, rows } = setup(laps);
      const sorted = (column: 'time' | 'number', direction: 'ascending' | 'descending') => {
        page.lapSort.set({ column, direction });
        fixture.detectChanges();
        return rows().map((row) => row[1]);
      };

      expect(sorted('time', 'ascending')).toEqual(['1', '3', '2']);
      expect(sorted('time', 'descending')).toEqual(['3', '1', '2']);
      expect(sorted('number', 'ascending')).toEqual(['1', '2', '3']);
    });
  });

  it('says there are no laps yet before the first start crossing', () => {
    const { fixture } = setup([]);

    expect(fixture.nativeElement.textContent.trim()).toBe('No laps yet.');
  });

  describe('ticking laps', () => {
    const [first, second, third] = [lap(0, 40_000), lap(40_000, 39_000), lap(79_000, 41_000)];

    it("ticks the live lap, as it's the lap being drawn, with a box on every row", () => {
      const { ticked, boxes } = setup([first, second], liveLap(79_000, 90_000));

      expect(ticked()).toEqual([true, false, false]);
      expect(boxes().map((box) => box.getAttribute('aria-label'))).toEqual(['Lap 3, live', 'Lap 2', 'Lap 1']);
    });

    it('ticks two laps at most: the other boxes are disabled until one is unticked', () => {
      const { tick, ticked, disabled } = setup([first, second], liveLap(79_000, 90_000));

      tick(2);

      expect(ticked()).toEqual([true, false, true]);
      expect(disabled()).toEqual([false, true, false]);

      tick(0);

      expect(ticked()).toEqual([false, false, true]);
      expect(disabled()).toEqual([false, false, false]);
    });

    it('marks the newer of two ticked laps as the focus line, solid, and the older as its dashed ghost, as the map draws them', () => {
      const { tick, swatches } = setup([first, second], liveLap(79_000, 90_000));

      expect(swatches()).toEqual([null, null, null]);

      tick(2);

      expect(swatches()).toEqual(['focus line', null, 'ghost line']);
    });

    it('hands the tick of a live lap ticked alone to the next live lap when it ends', () => {
      const { send, ticked } = setup([first, second], liveLap(79_000, 90_000));

      send([first, second, third], liveLap(120_000, 121_000));

      expect(ticked()).toEqual([true, false, false, false]);
    });

    it('keeps a live lap ticked with a past lap ticked when it ends, so they compare as whole laps', () => {
      const { send, tick, ticked } = setup([first, second], liveLap(79_000, 90_000));
      tick(2);

      send([first, second, third], liveLap(120_000, 121_000));

      expect(ticked()).toEqual([false, true, false, true]);
    });

    it('hands the tick of a live lap ticked with a past lap to the next live lap when it ends untimed', () => {
      const { send, tick, ticked } = setup([first, second], liveLap(79_000, 90_000));
      tick(2);

      send([first, second], liveLap(120_000, 121_000));

      expect(ticked()).toEqual([true, false, true]);
    });

    it('keeps nothing ticked through the end of a lap once every lap is unticked', () => {
      const { send, tick, ticked } = setup([first, second], liveLap(79_000, 90_000));
      tick(0);

      send([first, second, third], liveLap(120_000, 121_000));

      expect(ticked()).toEqual([false, false, false, false]);
    });

    // A track with a finish line (accel, autocross) has no live lap from the finish to the next start
    it('hands the tick of a live lap ticked alone on to the next across the gap after a finish line', () => {
      const { send, ticked } = setup([first, second], liveLap(79_000, 90_000));

      send([first, second, third]);

      expect(ticked()).toEqual([true, false, false]);

      send([first, second, third], liveLap(130_000, 131_000));

      expect(ticked()).toEqual([true, false, false, false]);
    });

    it('keeps nothing ticked across the gap after a finish line once every lap is unticked', () => {
      const { send, tick, ticked } = setup([first, second], liveLap(79_000, 90_000));
      tick(0);

      send([first, second, third]);
      send([first, second, third], liveLap(130_000, 131_000));

      expect(ticked()).toEqual([false, false, false, false]);
    });

    it('drops the tick of a live lap that hides, as the map and Compare would draw a lap the table no longer shows', () => {
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const { page, send, ticked } = setup([first, second], liveLap(79_000, 90_000));

      vi.advanceTimersByTime(10 * 60_000);
      send([first, second], liveLap(79_000, 90_000));

      expect(page.ticked()).toEqual([]);

      // the car drives off again after its stop
      send([first, second], liveLap(500_000, 501_000));

      expect(ticked()).toEqual([true, false, false]);
    });

    it('ticks the live lap again once a moved start line re-times the run and its ticked laps are gone', () => {
      const { send, tick, ticked } = setup([first, second], liveLap(79_000, 90_000));
      tick(2);

      send([lap(500, 40_000), lap(40_500, 39_000)], liveLap(79_500, 90_000));

      expect(ticked()).toEqual([true, false, false]);
    });

    it('ticks the first live lap of a new run', () => {
      const { storage, fixture, tick, ticked } = setup([first, second], liveLap(79_000, 90_000));
      tick(0);

      storage.setCurrentRunId(2);
      storage.setLiveLaps({ runId: 2, laps: {}, live: { 7: liveLap(1_000, 2_000) } });
      fixture.detectChanges();

      expect(ticked()).toEqual([true]);
    });
  });

  describe('sorting by a column title', () => {
    // laps 1 to 4: 41.0 s, 40.0 s with an energy gap, 40.5 s and 39.5 s, using 180, —, 170 and 175 Wh
    const laps = [lap(0, 41_000, 180), lap(41_000, 40_000, null), lap(81_000, 40_500, 170), lap(121_500, 39_500, 175)];

    /** Clicks the title of `column` */
    const sortBy = (fixture: ComponentFixture<LapsTableComponent>, column: string) => {
      const titles = [...fixture.nativeElement.querySelectorAll('th button')] as HTMLButtonElement[];
      titles.find((title) => title.textContent?.includes(column))!.click();
      fixture.detectChanges();
    };
    /** The sorted column's title and the way it's sorted, as a screen reader hears it */
    const sorted = (fixture: ComponentFixture<LapsTableComponent>) =>
      [...fixture.nativeElement.querySelectorAll('th[aria-sort]')].map((title: HTMLElement) => [
        title.querySelector('button')?.firstChild?.textContent?.trim(),
        title.getAttribute('aria-sort'),
        title.querySelector('button ui-icon')?.textContent?.trim()
      ]);

    it('sorts ascending, then descending, then back to newest first', () => {
      const { fixture, rows } = setup(laps);
      const numbers = () => rows().map((row) => row[1]);

      sortBy(fixture, 'Time');

      expect(numbers()).toEqual(['4', '2', '3', '1']);
      expect(sorted(fixture)).toEqual([['Time', 'ascending', 'arrow_upward']]);

      sortBy(fixture, 'Time');

      expect(numbers()).toEqual(['1', '3', '2', '4']);
      expect(sorted(fixture)).toEqual([['Time', 'descending', 'arrow_downward']]);

      sortBy(fixture, 'Time');

      expect(numbers()).toEqual(['4', '3', '2', '1']);
      expect(sorted(fixture)).toEqual([]);
    });

    it('starts another column at ascending', () => {
      const { fixture, rows } = setup(laps);
      sortBy(fixture, 'Time');

      sortBy(fixture, '#');

      expect(rows().map((row) => row[1])).toEqual(['1', '2', '3', '4']);
      expect(sorted(fixture)).toEqual([['#', 'ascending', 'arrow_upward']]);
    });

    it('sorts Δ best as Time', () => {
      const { fixture, rows } = setup(laps);

      sortBy(fixture, 'Δ best');

      expect(rows().map((row) => row[1])).toEqual(['4', '2', '3', '1']);
      expect(sorted(fixture)).toEqual([['Δ best', 'ascending', 'arrow_upward']]);
    });

    it("sorts a data gap's — last both ways", () => {
      const { fixture, rows } = setup(laps);
      const numbers = () => rows().map((row) => row[1]);

      sortBy(fixture, 'Energy');

      expect(numbers()).toEqual(['3', '4', '1', '2']);

      sortBy(fixture, 'Energy');

      expect(numbers()).toEqual(['1', '4', '3', '2']);
    });

    it('sorts by a column the menu adds, its — last both ways', () => {
      const socEnds = [59, null, 62, 57];
      const { page, fixture, rows } = setup(laps.map((lap, index) => ({ ...lap, socEndPct: socEnds[index] })));
      page.columns.set(showing('socEnd'));
      fixture.detectChanges();
      const numbers = () => rows().map((row) => row[1]);

      sortBy(fixture, 'SoC');

      expect(numbers()).toEqual(['4', '1', '3', '2']);
      expect(sorted(fixture)).toEqual([['SoC', 'ascending', 'arrow_upward']]);

      sortBy(fixture, 'SoC');

      expect(numbers()).toEqual(['3', '1', '4', '2']);
    });

    it("sorts Faults by each lap's count", () => {
      const { page, fixture, rows } = setup(laps);
      // one fault in lap 1 and two in lap 3
      TestBed.inject(FaultService).addFault([
        fault('Critical/Cell_open_wire', 10_000),
        fault('Critical/Cell_open_wire', 90_000),
        fault('Critical/Cell_open_wire', 100_000)
      ]);
      page.columns.set(showing('faults'));
      fixture.detectChanges();

      sortBy(fixture, 'Faults');

      expect(rows().map((row) => row[1])).toEqual(['4', '2', '1', '3']);
    });

    it('keeps the live lap on top, and each tick with its lap', () => {
      const { fixture, rows, tick, ticked } = setup(laps, liveLap(161_000, 170_000));
      tick(4);

      sortBy(fixture, 'Time');

      expect(rows().map((row) => row[1])).toEqual(['5', '4', '2', '3', '1']);
      expect(ticked()).toEqual([true, false, false, false, true]);
    });
  });

  describe('the live lap', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('heads the laps with its number, its running time, its energy so far and its Δ best', () => {
      const { rows, liveRow } = setup([lap(0, 40_000), lap(40_000, 39_000)], liveLap(79_000, 103_800));

      expect(rows()[0]).toEqual(['', '3', '00:24.80', '104.9 Wh', '—']);
      expect(liveRow().cells[1].querySelector('[aria-label="live"]')).not.toBeNull();
      expect(rows()[1][1]).toBe('2');
    });

    it('is the only row in the first lap', () => {
      const { rows } = setup([], liveLap(0, 24_800));

      expect(rows()).toEqual([['', '1', '00:24.80', '104.9 Wh', '—']]);
    });

    it('keeps its time running between resends and through a GPS dropout, never stepping back', () => {
      const { send, rows, wait } = setup([], liveLap(0, 24_800));
      wait(1000);

      expect(rows()[0][2]).toBe('00:25.80');

      // the newest fix stands still while scylla resends
      send([], liveLap(0, 24_800, 106));
      wait(1000);

      expect(rows()[0][2]).toBe('00:26.80');

      // a fix that took longer to arrive
      send([], liveLap(0, 26_700));

      expect(rows()[0][2]).toBe('00:26.80');
    });

    it('keeps its time when the table is shown again, as collapsing Laps or a narrower window does', () => {
      const { send, rows, wait, fixture } = setup([], liveLap(0, 24_800));
      wait(1000);
      // a GPS dropout: the newest fix stands still while scylla resends
      send([], liveLap(0, 24_800));
      wait(7000);

      expect(rows()[0][2]).toBe('00:32.80');

      fixture.destroy();
      const shown = TestBed.createComponent(LapsTableComponent);
      shown.detectChanges();

      expect(shown.nativeElement.querySelector('tbody tr').cells[2].textContent).toContain('00:32.80');
    });

    it('starts its time over when the next lap begins', () => {
      const { send, rows, wait } = setup([], liveLap(0, 24_800));
      wait(16_000);

      send([lap(0, 40_000)], liveLap(40_000, 40_500));

      expect(rows().map((row) => row.slice(1, 3))).toEqual([
        ['2', '00:00.50'],
        ['1', '00:40.00']
      ]);
    });

    it('hides once its time passes the longest lap scylla times with no GPS, even as scylla sends nothing more', () => {
      const { fixture, send, wait } = setup([], liveLap(0, 24_800));

      wait(10 * 60_000 - 24_800);

      expect(fixture.nativeElement.textContent).toContain('10:00.00');

      wait(250);

      expect(fixture.nativeElement.textContent.trim()).toBe('No laps yet.');

      send([], liveLap(0, 24_800));

      expect(fixture.nativeElement.textContent.trim()).toBe('No laps yet.');
    });

    it('fills the added columns with its values so far, as Compare reads them, and the battery as it is now', () => {
      // 10 s and 200 m into the lap, using 40 Wh, with the pack at most 35.43 °C
      const live = { ...liveLap(40_000, 50_000, 40), distanceM: 200, maxPackTempC: 35.43 };
      const { page, storage, fixture, liveRow } = setup([lap(0, 40_000)], live);
      TestBed.inject(FaultService).addFault([fault('Critical/Cell_open_wire', 45_000)]);
      page.columns.set(showing('whPerKm', 'avgKw', 'socEnd', 'maxPackTemp', 'faults'));
      fixture.detectChanges();
      const cells = () => [...liveRow().cells].slice(3);

      // none yet, then one over 5 s old, which a completed lap has none for either
      storage.addValue(topics.stateOfCharge(), { values: ['0.6'], time: '44999', unit: '%' });
      fixture.detectChanges();

      expect(cells()[2].textContent?.trim()).toBe('—');
      expect(cells()[2].title).toBe('No recent state of charge.');

      storage.addValue(topics.stateOfCharge(), { values: ['0.594'], time: '45000', unit: '%' });
      fixture.detectChanges();

      expect(cells().map((cell) => cell.lastChild?.textContent?.trim())).toEqual(['200', '14.4 kW', '59%', '35.4°', '1']);
    });

    it('has no Wh/km or Avg kW until it has a distance and time to divide by, which is no data gap', () => {
      const { page, fixture, liveRow } = setup([lap(0, 40_000)], liveLap(40_000, 40_000, 0));
      page.columns.set(showing('whPerKm', 'avgKw'));
      fixture.detectChanges();

      expect([...liveRow().cells].slice(3).map((cell) => [cell.textContent?.trim(), cell.title])).toEqual([
        ['—', ''],
        ['—', '']
      ]);
    });

    it('is marked stale while GPS is, to gray its values and the color of its gap, as they stop with the car', () => {
      const { wait, fixture, liveRow } = setup([lap(0, 40_000)], { ...liveLap(40_000, 64_800), deltaBestMs: -180 });
      const stale = () =>
        [...fixture.nativeElement.querySelectorAll('tbody tr')].map((row: HTMLElement) => row.hasAttribute('data-stale'));

      expect(stale()).toEqual([false, false]);
      expect(liveRow().cells[4].dataset['tone']).toBe('good');

      // no fix since the page opened, for longer than GPS may be gone
      wait(2250);

      expect(stale()).toEqual([true, false]);
      expect(liveRow().cells[4].dataset['tone']).toBe('plain');
    });
  });

  describe('the optional columns', () => {
    // 36 s over 640 m using 120 Wh, ending at 59.4% state of charge with the pack at most 35.43 °C
    const driven: TimedLap = { ...lap(0, 36_000, 120), distanceM: 640, maxPackTempC: 35.43, socEndPct: 59.4 };
    const all = ['energy', 'delta', 'whPerKm', 'avgKw', 'socEnd', 'maxPackTemp', 'faults'] as const;

    it('follows # and Time in their own order, a cell for each on every row', () => {
      const { page, fixture, titles, rows } = setup([driven], liveLap(36_000, 40_000));

      page.columns.set(showing('delta', 'whPerKm', 'faults'));
      fixture.detectChanges();

      expect(titles()).toEqual(['Show', '#', 'Time', 'Δ best', 'Wh/km', 'Faults']);
      expect(rows().map((row) => row.length)).toEqual([6, 6]);
    });

    it("reads each completed lap's Wh/km, Avg kW, SoC at end, Max pack °C and faults as Compare reads a whole lap", () => {
      const { page, fixture, rows } = setup([driven]);
      // one fault in the lap, and one as the next began
      TestBed.inject(FaultService).addFault([
        fault('Critical/Cell_open_wire', 10_000),
        fault('Critical/Cell_open_wire', 36_000)
      ]);

      page.columns.set(showing(...all));
      fixture.detectChanges();

      expect(rows()).toEqual([
        ['', '1', '00:36.00', '120.0 Wh', 'Best lap 00:00.00', '188', '12.0 kW', '59%', '35.4°', '1']
      ]);
    });

    it("leads a lap's faults with the worst one's sign, as its pin has", () => {
      const { page, fixture, rows } = setup([lap(0, 36_000), lap(36_000, 72_000), lap(72_000, 108_000)]);
      TestBed.inject(FaultService).addFault([
        fault('Non-Critical/Low_SoC', 10_000),
        fault('Critical/Cell_open_wire', 20_000),
        fault('Non-Critical/Low_SoC', 40_000)
      ]);

      page.columns.set(showing('faults'));
      fixture.detectChanges();

      const faults = [...fixture.nativeElement.querySelectorAll('tbody tr')].map((row: HTMLTableRowElement) => row.cells[3]);
      expect(rows().map((row) => row[3])).toEqual(['0', '1', '2']);
      expect(faults.map((cell) => cell.querySelector('ui-icon')?.textContent?.trim() ?? null)).toEqual([
        null,
        'warning',
        'error'
      ]);
    });

    it('shows — for the faults of a lap that began before the oldest of the 100 scylla keeps, as it may have dropped some', () => {
      const { page, fixture, rows } = setup([lap(0, 36_000), lap(36_000, 72_000), lap(72_000, 108_000)]);
      const faults = Array.from({ length: 100 }, (_, index) => fault('Critical/Cell_open_wire', 40_000 + index));
      page.columns.set(showing('faults'));
      TestBed.inject(FaultService).addFault(faults.slice(1));
      fixture.detectChanges();

      expect(rows().map((row) => row[3])).toEqual(['0', '99', '0']);

      TestBed.inject(FaultService).addFault(faults);
      fixture.detectChanges();

      expect(rows().map((row) => row[3])).toEqual(['0', '—', '—']);
    });

    it("shows — for a missing value, saying why on hover as Energy's does", () => {
      // an energy gap, no pack temperature and no state of charge
      const { page, fixture, rows } = setup([{ ...lap(0, 36_000, null), distanceM: 640 }]);

      page.columns.set(showing('whPerKm', 'avgKw', 'socEnd', 'maxPackTemp', 'faults'));
      fixture.detectChanges();

      expect(rows()[0]).toEqual(['', '1', '00:36.00', '—', '—', '—', '—', '0']);
      const titled = [...fixture.nativeElement.querySelector('tbody tr').cells].map((cell: HTMLElement) =>
        cell.getAttribute('title')
      );
      expect(titled.slice(3)).toEqual([
        'No energy data for part of this lap.',
        'No energy data for part of this lap.',
        "No state of charge within 5 s of the lap's end.",
        'No pack temperature during this lap.',
        null
      ]);
    });

    it('scrolls sideways to the title of a column the menu adds, leaving the list where it is, and not as one goes', () => {
      const { page, fixture } = setup([driven]);
      const body = fixture.nativeElement.parentElement as HTMLElement;
      // The test DOM has no layout: a body 360px wide, with Faults past its right edge and Energy under the pins
      const lefts: Record<string, number> = { faults: 500, energy: 100 };
      vi.spyOn(body, 'clientWidth', 'get').mockReturnValue(360);
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        return new DOMRect(lefts[this.getAttribute('data-column') ?? ''], 0, 75, 0);
      });
      [body.scrollLeft, body.scrollTop] = [0, 200];
      const show = (...columns: OptionalColumn[]) => {
        page.columns.set(showing(...columns));
        fixture.detectChanges();
        return body.scrollLeft;
      };

      // its right edge 22px in from the body's
      expect(show('energy', 'delta', 'faults')).toBe(500 + 75 - (360 - 22));
      expect(show('delta', 'faults')).toBe(237);
      // its left edge where the pins end
      expect(show('energy', 'delta', 'faults')).toBe(237 - (178 - 100));
      expect(body.scrollTop).toBe(200);
    });

    describe('dragging a title', () => {
      /** The table showing Energy, Δ best and Faults, and its title of a column */
      const dragging = () => {
        const table = setup([driven]);
        table.page.columns.set(showing('energy', 'delta', 'faults'));
        table.fixture.detectChanges();
        const title = (column: string) =>
          table.fixture.nativeElement.querySelector(`th[data-column="${column}"]`) as HTMLElement;
        return { ...table, title };
      };

      it("moves its column, title and values, to the place it's dropped on, and nothing before then", () => {
        const { fixture, title, titles, rows } = dragging();

        const { drop } = drag(title('faults'), title('energy'));
        fixture.detectChanges();

        expect(titles().slice(3)).toEqual(['Energy', 'Δ best', 'Faults']);
        expect(title('faults').dataset['dragged']).toBe('true');

        drop();
        fixture.detectChanges();

        expect(titles().slice(3)).toEqual(['Faults', 'Energy', 'Δ best']);
        expect(rows()[0].slice(3)).toEqual(['0', '120.0 Wh', 'Best lap 00:00.00']);
        expect(title('faults').dataset['dragged']).toBeUndefined();
      });

      it('marks the edge it would land on: before a title to its left, after one to its right', () => {
        const { fixture, title } = dragging();

        const left = drag(title('delta'), title('energy'));
        fixture.detectChanges();
        expect(title('energy').dataset['drop']).toBe('before');
        left.drop();

        const right = drag(title('delta'), title('faults'));
        fixture.detectChanges();
        expect(title('faults').dataset['drop']).toBe('after');
        right.drop();
        fixture.detectChanges();
        expect(title('faults').dataset['drop']).toBeUndefined();
      });

      it('moves its column from the keyboard too, a shown place at a time, and keeps the focus on it', async () => {
        const { page, fixture, title, titles } = dragging();
        document.body.append(fixture.nativeElement);
        const press = async (key: string) => {
          document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey: true, bubbles: true }));
          await fixture.whenStable();
        };
        title('delta').querySelector('button')?.focus();

        await press('ArrowRight');
        expect(titles().slice(3)).toEqual(['Energy', 'Faults', 'Δ best']);
        expect(document.activeElement).toBe(title('delta').querySelector('button'));

        await press('ArrowRight');
        await press('ArrowLeft');
        await press('ArrowLeft');
        await press('ArrowLeft');
        expect(titles().slice(1)).toEqual(['#', 'Time', 'Δ best', 'Energy', 'Faults']);
        expect(page.lapSort()).toBeNull();
      });

      it('keeps # and Time first: neither can be dragged, nor dropped on', () => {
        const { fixture, title, titles } = dragging();

        expect([title('number').draggable, title('time').draggable, title('energy').draggable]).toEqual([
          false,
          false,
          true
        ]);

        drag(title('delta'), title('time')).drop();
        fixture.detectChanges();

        expect(titles().slice(1)).toEqual(['#', 'Time', 'Energy', 'Δ best', 'Faults']);
      });
    });
  });
});
