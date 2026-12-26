import { TestBed } from '@angular/core/testing';
import Storage from 'src/services/storage.service';
import { ToastService } from 'src/ui/toast/toast.service';
import { MapPageService } from './map-page.service';
import { failed, fix, json, lap, lapDetail, liveLap, pending, placed, settle, tick } from './map.testing';

const lap1 = lap(1_500, 4_500);
const lap2 = lap(4_500, 7_500);
const live = liveLap(7_500, 10_000);
const runLaps = () => ({ runId: 1, laps: { 7: [lap1, lap2] }, live: { 7: live } });

/** The page on track 7, run 1, with laps 1 and 2 completed, lap 3 being driven and `ticked` ticked */
const setup = async (ticked: number[]) => {
  // How scylla answers for a ticked lap
  const answer = { lap: () => Promise.resolve(json(lapDetail([fix(1)]))) };
  const fetchSpy = vi
    .spyOn(window, 'fetch')
    .mockImplementation((url) => (String(url).includes('/laps/') ? answer.lap() : pending));
  TestBed.configureTestingModule({ providers: [MapPageService] });
  const storage = TestBed.inject(Storage);
  storage.setCurrentRunId(1);
  storage.setTracks([placed]);
  const sent = runLaps();
  storage.setLiveLaps(sent);
  const page = TestBed.inject(MapPageService);
  page.selectedTrackId.set(7);
  tick(page, ticked);
  const settled = async () => {
    TestBed.tick();
    await settle();
  };
  await settled();
  return {
    page,
    storage,
    sent,
    answer,
    settled,
    /** The laps asked for so far, by their start and end */
    asked: () =>
      fetchSpy.mock.calls.flatMap(([url]) => {
        const [, span] = String(url).split('/laps/1/');
        return span ? [span] : [];
      }),
    /** Each ticked lap's path, newest first */
    paths: () => page.tickedLaps().map((ticked) => (ticked.live ? 'live' : ticked.detail?.path))
  };
};

describe("MapPageService's ticked laps", () => {
  it('loads each completed lap ticked, and not the live one', async () => {
    const { asked, paths } = await setup([lap1.startMs, live.startMs]);

    expect(asked()).toEqual(['1500/4500']);
    expect(paths()).toEqual(['live', [fix(1)]]);
  });

  it('loads nothing more as the live lap goes on', async () => {
    const { storage, sent, asked, settled } = await setup([lap1.startMs, live.startMs]);
    for (const lastFixMs of [11_000, 12_000]) {
      storage.setLiveLaps({ ...sent, live: { 7: liveLap(7_500, lastFixMs) } });
      await settled();
    }

    expect(asked().length).toBe(1);
  });

  it("loads a lap again when scylla resends the laps, as only its samples may have changed, showing the last copy until it's in", async () => {
    const { storage, answer, asked, settled, paths } = await setup([lap1.startMs]);
    let finish: (response: Response) => void = () => undefined;
    answer.lap = () => new Promise((resolve) => (finish = resolve));
    storage.setLiveLaps(runLaps());
    await settled();

    expect(asked().length).toBe(2);
    expect(paths()).toEqual([[fix(1)]]);

    finish(json(lapDetail([fix(2)])));
    await settled();

    expect(paths()).toEqual([[fix(2)]]);
  });

  it('keeps a loaded lap when loading it again fails', async () => {
    const { page, answer, settled, paths } = await setup([lap1.startMs, lap2.startMs]);
    answer.lap = () => Promise.resolve(failed);
    page.toggleTick(lap2.startMs);
    await settled();

    expect(paths()).toEqual([[fix(1)]]);
  });

  it('shows a lap as soon as it loads, however slow the other one is', async () => {
    const { page, answer, settled, paths } = await setup([lap1.startMs]);
    // lap 1 is asked for again as lap 2 is ticked, and only that request hangs
    const slow = [pending, Promise.resolve(json(lapDetail([fix(2)])))];
    answer.lap = () => slow.shift()!;
    page.toggleTick(lap2.startMs);
    await settled();

    expect(paths()).toEqual([[fix(2)], [fix(1)]]);
  });

  it("says a lap didn't load once, not each time scylla resends the laps", async () => {
    const { page, storage, answer, settled } = await setup([lap1.startMs]);
    const toast = vi.spyOn(TestBed.inject(ToastService), 'add');
    answer.lap = () => Promise.resolve(failed);
    page.toggleTick(lap2.startMs);
    await settled();
    storage.setLiveLaps(runLaps());
    await settled();

    expect(toast).toHaveBeenCalledTimes(1);
  });
});
