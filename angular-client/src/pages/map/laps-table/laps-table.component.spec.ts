import { TestBed } from '@angular/core/testing';
import Storage from 'src/services/storage.service';
import { TimedLap } from 'src/utils/types.utils';
import { MapPageService } from '../map-page.service';
import { lap as completedLap, pending, placed } from '../map.testing';
import LapsTableComponent from './laps-table.component';

const lap = (startMs: number, durationMs: number, energyWh: number | null = 14.23): TimedLap =>
  completedLap(startMs, startMs + durationMs, { energyWh });

/** The laps table on a map page with track 7 selected, where run 1 has `laps` on it */
const setup = (laps: TimedLap[]) => {
  vi.spyOn(window, 'fetch').mockImplementation(() => pending);
  TestBed.configureTestingModule({ providers: [MapPageService] });
  const storage = TestBed.inject(Storage);
  storage.setCurrentRunId(1);
  storage.setTracks([placed]);
  TestBed.inject(MapPageService).selectedTrackId.set(7);
  const fixture = TestBed.createComponent(LapsTableComponent);
  /** scylla's next resend of the run's laps */
  const send = (laps: TimedLap[]) => {
    storage.setLiveLaps({ runId: 1, laps: { 7: laps } });
    fixture.detectChanges();
  };
  send(laps);
  /** Each row's cells' text, top to bottom */
  const rows = () =>
    [...fixture.nativeElement.querySelectorAll('tbody tr')].map((row: HTMLTableRowElement) =>
      [...row.cells].map((cell) => cell.textContent?.trim())
    );
  /** The column titles */
  const titles = () => [...fixture.nativeElement.querySelectorAll('th')].map((title: HTMLElement) => title.textContent);
  return { fixture, send, rows, titles };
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

  it('explains a data gap on hover', () => {
    const { fixture } = setup([lap(0, 41_000, null), lap(41_000, 40_000)]);
    const titles = [...fixture.nativeElement.querySelectorAll('tbody tr')].map((row: HTMLTableRowElement) =>
      row.cells[2].getAttribute('title')
    );

    expect(titles).toEqual([null, 'No energy data for part of this lap.']);
  });

  it('says there are no laps yet before the first start crossing', () => {
    const { fixture } = setup([]);

    expect(fixture.nativeElement.textContent.trim()).toBe('No laps yet.');
  });
});
