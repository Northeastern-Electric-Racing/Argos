import { TestBed } from '@angular/core/testing';
import Storage from 'src/services/storage.service';
import { LiveLap, TimedLap } from 'src/utils/types.utils';
import { MapPageService } from '../map-page.service';
import { lap as completedLap, liveLap, pending, placed } from '../map.testing';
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
  TestBed.inject(MapPageService).selectedTrackId.set(7);
  const fixture = TestBed.createComponent(LapsTableComponent);
  /** scylla's next resend of the run's laps */
  const send = (laps: TimedLap[], live: LiveLap | null = null) => {
    storage.setLiveLaps({ runId: 1, laps: { 7: laps }, live: live ? { 7: live } : {} });
    fixture.detectChanges();
  };
  send(laps, live);
  /** Each row's cells' text, top to bottom */
  const rows = () =>
    [...fixture.nativeElement.querySelectorAll('tbody tr')].map((row: HTMLTableRowElement) =>
      [...row.cells].map((cell) => cell.textContent?.trim())
    );
  const liveRow = () => fixture.nativeElement.querySelector('tbody tr') as HTMLTableRowElement;
  /** The browser's clock moves on `ms` */
  const wait = (ms: number) => {
    vi.advanceTimersByTime(ms);
    fixture.detectChanges();
  };
  /** The column titles */
  const titles = () => [...fixture.nativeElement.querySelectorAll('th')].map((title: HTMLElement) => title.textContent);
  return { fixture, send, rows, liveRow, wait, titles };
};

describe('LapsTableComponent', () => {
  it("shows each lap's energy beside its times, updating as scylla sends it", () => {
    const { send, rows, titles } = setup([lap(0, 72500, null)]);

    expect(titles()).toEqual(['#', 'Time', 'Energy', 'Δ best']);
    expect(rows()).toEqual([['1', '01:12.50', '—', 'Best lap 00:00.00']]);

    send([lap(0, 72500)]);

    expect(rows()[0][2]).toBe('14.2 Wh');
  });

  it('lists the newest lap first, with each gap to the best', () => {
    const { rows } = setup([lap(0, 41_000), lap(41_000, 40_000), lap(81_000, 40_500)]);

    expect(rows().map((row) => row[0])).toEqual(['3', '2', '1']);
    expect(rows().map((row) => row[3])).toEqual(['+00:00.50', 'Best lap 00:00.00', '+00:01.00']);
  });

  it('colors only the best lap and the live lap: green for the best or while ahead of it, red while behind', () => {
    const live = (deltaBestMs: number | null) => ({ ...liveLap(81_000, 90_000), deltaBestMs });
    const { send, fixture } = setup([lap(0, 40_000), lap(40_000, 41_000)], live(-180));
    const tones = () =>
      [...fixture.nativeElement.querySelectorAll('tbody tr')].map(
        (row: HTMLTableRowElement) => row.cells[3].dataset['tone']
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
      row.cells[2].getAttribute('title')
    );

    expect(titles).toEqual(['No energy data for part of this lap.', null, 'No energy data for part of this lap.']);
  });

  it('says there are no laps yet before the first start crossing', () => {
    const { fixture } = setup([]);

    expect(fixture.nativeElement.textContent.trim()).toBe('No laps yet.');
  });

  describe('the live lap', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('heads the laps with its number, its running time, its energy so far and its Δ best', () => {
      const { rows, liveRow } = setup([lap(0, 40_000), lap(40_000, 39_000)], liveLap(79_000, 103_800));

      expect(rows()[0]).toEqual(['3', '00:24.80', '104.9 Wh', '—']);
      expect(liveRow().cells[0].querySelector('[aria-label="live"]')).not.toBeNull();
      expect(rows()[1][0]).toBe('2');
    });

    it('is the only row in the first lap', () => {
      const { rows } = setup([], liveLap(0, 24_800));

      expect(rows()).toEqual([['1', '00:24.80', '104.9 Wh', '—']]);
    });

    it('keeps its time running between resends and through a GPS dropout, never stepping back', () => {
      const { send, rows, wait } = setup([], liveLap(0, 24_800));
      wait(1000);

      expect(rows()[0][1]).toBe('00:25.80');

      // the newest fix stands still while scylla resends
      send([], liveLap(0, 24_800, 106));
      wait(1000);

      expect(rows()[0][1]).toBe('00:26.80');

      // a fix that took longer to arrive
      send([], liveLap(0, 26_700));

      expect(rows()[0][1]).toBe('00:26.80');
    });

    it('keeps its time when the table is shown again, as collapsing Laps or a narrower window does', () => {
      const { send, rows, wait, fixture } = setup([], liveLap(0, 24_800));
      wait(1000);
      // a GPS dropout: the newest fix stands still while scylla resends
      send([], liveLap(0, 24_800));
      wait(7000);

      expect(rows()[0][1]).toBe('00:32.80');

      fixture.destroy();
      const shown = TestBed.createComponent(LapsTableComponent);
      shown.detectChanges();

      expect(shown.nativeElement.querySelector('tbody tr').cells[1].textContent).toContain('00:32.80');
    });

    it('starts its time over when the next lap begins', () => {
      const { send, rows, wait } = setup([], liveLap(0, 24_800));
      wait(16_000);

      send([lap(0, 40_000)], liveLap(40_000, 40_500));

      expect(rows().map((row) => row.slice(0, 2))).toEqual([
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

    it('is marked stale while GPS is, to gray its values and the color of its gap, as they stop with the car', () => {
      const { wait, fixture, liveRow } = setup([lap(0, 40_000)], { ...liveLap(40_000, 64_800), deltaBestMs: -180 });
      const stale = () =>
        [...fixture.nativeElement.querySelectorAll('tbody tr')].map((row: HTMLElement) => row.hasAttribute('data-stale'));

      expect(stale()).toEqual([false, false]);
      expect(liveRow().cells[3].dataset['tone']).toBe('good');

      // no fix since the page opened, for longer than GPS may be gone
      wait(2250);

      expect(stale()).toEqual([true, false]);
      expect(liveRow().cells[3].dataset['tone']).toBe('plain');
    });
  });
});
