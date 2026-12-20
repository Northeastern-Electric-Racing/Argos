import { Component, output } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed';
import { TabsHarness } from '@angular/aria/tabs/testing';
import { LngLatBounds, Map as MapLibreMap, Marker } from 'maplibre-gl';
import Storage from 'src/services/storage.service';
import { ToastService } from 'src/ui/toast/toast.service';
import { LINES } from 'src/utils/map.utils';
import { topics } from 'src/utils/topic.utils';
import { Coordinate, Fix, RunLaps, Track } from 'src/utils/types.utils';
import MapCanvasComponent from './map-canvas/map-canvas.component';
import MapComponent from './map.component';
import { OPTIONAL_COLUMNS } from './laps-columns';
import { MapPageService } from './map-page.service';
import { loadView, saveView } from './saved-view';
import {
  answerLaps,
  failed,
  json,
  lap,
  laps,
  liveFix,
  liveLap,
  pending,
  placed,
  settle,
  showing,
  tick,
  track
} from './map.testing';

const fix = (lat: number, timeMs: number): Fix => ({ lat, lon: -84, timeMs });

@Component({ selector: 'map-canvas', template: '' })
class StubMapCanvasComponent {
  loaded = output<MapLibreMap>();
}

/** A map that shows all of the trace and draws nothing (a real one needs WebGL), with `more` of what a test needs */
const fakeMap = (more: object = {}) =>
  ({
    getSource: () => undefined,
    getCanvas: () => ({ style: {} }),
    on: () => undefined,
    fitBounds: () => undefined,
    getBounds: () => new LngLatBounds([-85, 41], [-83, 43]),
    project: () => ({ x: 300, y: 300 }),
    ...more
  }) as unknown as MapLibreMap;

/** The map page, with `respond` answering its requests by URL */
const setup = (respond: (url: string) => Promise<Response> = () => pending) => {
  const fetchSpy = vi.spyOn(window, 'fetch').mockImplementation((url) => respond(String(url)));
  // The timing lines' ends, which only a real map takes
  vi.spyOn(Marker.prototype, 'addTo').mockReturnThis();
  TestBed.overrideComponent(MapComponent, {
    remove: { imports: [MapCanvasComponent] },
    add: { imports: [StubMapCanvasComponent] }
  });
  const storage = TestBed.inject(Storage);
  const fixture = TestBed.createComponent(MapComponent);
  const calls = (path: RegExp) => fetchSpy.mock.calls.filter(([url]) => path.test(String(url)));
  const page = fixture.debugElement.injector.get(MapPageService);
  return { calls, storage, fixture, map: fixture.componentInstance, page };
};

describe('MapComponent live trace and laps', () => {
  it('follows the current run', () => {
    const { storage, page } = setup();
    storage.setCurrentRunId(1);
    storage.setCurrentRunId(2);

    expect(page.runId()).toBe(2);
  });

  it('clears the trace and laps when the run changes', () => {
    const { storage, fixture, page } = setup();
    storage.setCurrentRunId(1);
    storage.setTracks([track(7)]);
    page.selectedTrackId.set(7);
    storage.setLiveLaps({ runId: 1, laps: { 7: laps }, live: {} });
    fixture.detectChanges();
    storage.addValue(topics.gpsLocation(), liveFix(42, 1000));

    expect(page.trace()).toEqual([fix(42, 1000)]);
    expect(page.laps()).toEqual(laps);

    storage.setCurrentRunId(2);
    fixture.detectChanges();

    expect(page.trace()).toEqual([]);
    expect(page.laps()).toEqual([]);
  });

  it("shows the run's stored trace, then appends only newer live fixes", async () => {
    const { storage, fixture, page } = setup((url) =>
      url.endsWith('/trace/1') ? Promise.resolve(json([fix(42, 1000), fix(42.0001, 2000)])) : pending
    );
    storage.setCurrentRunId(1);
    fixture.detectChanges();
    await settle();
    [liveFix(42.0002, 3000), liveFix(42.0003, 2500), liveFix(42.0003, 3000)].forEach((value) =>
      storage.addValue(topics.gpsLocation(), value)
    );

    expect(page.trace()).toEqual([fix(42, 1000), fix(42.0001, 2000), fix(42.0002, 3000)]);
  });

  it('keeps the trace when the socket drops, and fills in the fixes missed once it comes back on the same run', async () => {
    let stored = [fix(42, 1000)];
    const { storage, fixture, page } = setup((url) => (url.endsWith('/trace/1') ? Promise.resolve(json(stored)) : pending));
    storage.setCurrentRunId(1);
    fixture.detectChanges();
    await settle();
    // follows on from the stored trace, so only the socket's return can ask for it again
    storage.addValue(topics.gpsLocation(), liveFix(42, 1100));
    await settle();
    storage.setCurrentRunId(undefined);
    fixture.detectChanges();

    expect(page.trace()).toEqual([fix(42, 1000), fix(42, 1100)]);

    stored = [fix(42, 1000), fix(42, 1100), fix(42.0001, 2000)];
    storage.setCurrentRunId(1);
    storage.addValue(topics.gpsLocation(), liveFix(42.0002, 3000));
    fixture.detectChanges();
    await settle();

    expect(page.trace()).toEqual([fix(42, 1000), fix(42, 1100), fix(42.0001, 2000), fix(42.0002, 3000)]);
  });

  it("asks for the run's stored trace once per connection, though every message names the run", async () => {
    const { calls, storage, fixture } = setup();
    [1, 1, 1].forEach((runId) => {
      storage.setCurrentRunId(runId);
      fixture.detectChanges();
    });
    await settle();

    expect(calls(/\/trace\//).length).toBe(1);
  });

  it('keeps the live fixes newer than the stored trace when it arrives', async () => {
    let finishTrace: (response: Response) => void = () => undefined;
    const { storage, fixture, page } = setup((url) =>
      url.endsWith('/trace/1') ? new Promise((resolve) => (finishTrace = resolve)) : pending
    );
    storage.setCurrentRunId(1);
    fixture.detectChanges();
    storage.addValue(topics.gpsLocation(), liveFix(42.0001, 2000));
    storage.addValue(topics.gpsLocation(), liveFix(42.0003, 3000));
    finishTrace(json([fix(42, 1000), fix(42.0002, 2000)]));
    await settle();

    expect(page.trace()).toEqual([fix(42, 1000), fix(42.0002, 2000), fix(42.0003, 3000)]);
  });

  // scylla sends the page live fixes only once it hears the page reads them, which can be after it read the stored trace
  it('asks for the stored trace once more when fixes are missing between it and the live ones', async () => {
    const [before, missed, live] = [fix(42, 1000), fix(42.0001, 1100), fix(42.0004, 3000)];
    let stored = [before];
    const { calls, storage, fixture, page } = setup((url) =>
      url.endsWith('/trace/1') ? Promise.resolve(json(stored)) : pending
    );
    storage.setCurrentRunId(1);
    fixture.detectChanges();
    await settle();
    stored = [before, missed];
    storage.addValue(topics.gpsLocation(), liveFix(42.0004, 3000));
    await settle();

    expect(page.trace()).toEqual([before, missed, live]);
    expect(calls(/\/trace\//).length).toBe(2);
  });

  it('asks only that once in a real dropout, where the stored trace has no more', async () => {
    const { calls, storage, fixture } = setup((url) =>
      url.endsWith('/trace/1') ? Promise.resolve(json([fix(42, 1000)])) : pending
    );
    storage.setCurrentRunId(1);
    fixture.detectChanges();
    await settle();
    for (const timeMs of [3000, 3100, 3200]) {
      storage.addValue(topics.gpsLocation(), liveFix(42, timeMs));
      await settle();
    }

    expect(calls(/\/trace\//).length).toBe(2);
  });

  it("doesn't ask for the stored trace again when the live fixes follow on from it", async () => {
    const { calls, storage, fixture } = setup((url) =>
      url.endsWith('/trace/1') ? Promise.resolve(json([fix(42, 1000)])) : pending
    );
    storage.setCurrentRunId(1);
    fixture.detectChanges();
    await settle();
    [1100, 1200, 9000].forEach((timeMs) => storage.addValue(topics.gpsLocation(), liveFix(42, timeMs)));
    await settle();

    expect(calls(/\/trace\//).length).toBe(1);
  });

  it('toasts a failed stored trace and keeps drawing live fixes', async () => {
    const { storage, fixture, page } = setup((url) => (url.endsWith('/trace/1') ? Promise.resolve(failed) : pending));
    const toast = vi.spyOn(TestBed.inject(ToastService), 'add');
    storage.setCurrentRunId(1);
    fixture.detectChanges();
    await settle();
    storage.addValue(topics.gpsLocation(), liveFix(42, 1000));

    expect(toast).toHaveBeenCalledExactlyOnceWith({ severity: 'error', summary: 'GPS History Unavailable', detail: 'Down' });
    expect(page.trace()).toEqual([fix(42, 1000)]);
  });

  it.each([
    ['a malformed', ['', '']],
    ['an off-the-globe', ['91', '-84']],
    ['a (0, 0)', ['0', '0']]
  ])('skips %s live fix and keeps drawing the ones after it', (_, values) => {
    const { storage, fixture, map, page } = setup();
    map.onMapLoaded(fakeMap());
    storage.setCurrentRunId(1);
    fixture.detectChanges();
    storage.addValue(topics.gpsLocation(), { values, time: '500', unit: 'deg' });
    storage.addValue(topics.gpsLocation(), liveFix(42, 1000));

    expect(page.trace()).toEqual([fix(42, 1000)]);
  });

  it('skips a live fix far ahead of the one before it and keeps drawing the ones after it', () => {
    const { storage, fixture, page } = setup();
    storage.setCurrentRunId(1);
    fixture.detectChanges();
    // a clock an hour ahead, then a real minute-long dropout
    [1000, 3_601_000, 2000, 70_000, 71_000].forEach((timeMs, index) =>
      storage.addValue(topics.gpsLocation(), liveFix(42 + index / 100_000, timeMs))
    );

    expect(page.trace()).toEqual([fix(42, 1000), fix(42.00002, 2000), fix(42.00004, 71_000)]);
  });

  // It would draw a spike. scylla drops it too, so its laps don't have it
  it('skips a GPS jump, further than the car could have come, and the fix back from it', () => {
    const { storage, fixture, page } = setup();
    storage.setCurrentRunId(1);
    fixture.detectChanges();
    [42, 42.0003, 42, 42.00001].forEach((lat, index) =>
      storage.addValue(topics.gpsLocation(), liveFix(lat, 1000 + index * 100))
    );

    expect(page.trace()).toEqual([fix(42, 1000), fix(42.00001, 1300)]);
  });

  it('skips every fix of a GPS jump that lasts, and goes on from where it lands once that is a dropout', () => {
    const { storage, fixture, page } = setup();
    storage.setCurrentRunId(1);
    fixture.detectChanges();
    const send = (lat: number, timeMs: number) => storage.addValue(topics.gpsLocation(), liveFix(lat, timeMs));
    send(42, 1000);
    [1100, 1200, 1300].forEach((timeMs) => send(42.003, timeMs));
    [1400, 1500].forEach((timeMs) => send(42.00001, timeMs));
    expect(page.trace()).toEqual([fix(42, 1000), fix(42.00001, 1500)]);

    // 43 m away, so by 3 s the car could have driven there
    [2000, 3000, 3600].forEach((timeMs) => send(42.0004, timeMs));
    expect(page.trace()).toEqual([fix(42, 1000), fix(42.00001, 1500), fix(42.0004, 3600)]);
  });

  it('skips only a fix that arrives late', () => {
    const { storage, fixture, page } = setup();
    storage.setCurrentRunId(1);
    fixture.detectChanges();
    // north at 30 m/s, a fix every 0.1 s; the one at 0.1 s comes 0.4 s late, 12 m behind the car by then
    [0, 200, 300, 400, 500, 100, 600, 700].forEach((timeMs) =>
      storage.addValue(topics.gpsLocation(), liveFix(42 + (timeMs * 0.03) / 111_195, timeMs))
    );

    expect(page.trace().map(({ timeMs }) => timeMs)).toEqual([0, 200, 300, 400, 500, 600, 700]);
  });

  it('skips only the fix a small GPS shift shows in, though a fast car stays out of reach of where it was', () => {
    const { storage, fixture, page } = setup();
    storage.setCurrentRunId(1);
    fixture.detectChanges();
    // north at 39 m/s, a fix every 0.1 s, and 8 m further on from the sixth
    const fixes = Array.from({ length: 10 }, (_, index) =>
      fix(42 + (index * 3.9 + (index < 5 ? 0 : 8)) / 111_195, index * 100)
    );
    fixes.forEach(({ lat, timeMs }) => storage.addValue(topics.gpsLocation(), liveFix(lat, timeMs)));

    expect(page.trace().map(({ timeMs }) => timeMs)).toEqual([0, 100, 200, 300, 400, 600, 700, 800, 900]);
  });

  it('keeps the last 10 minutes of fixes, however long the run', async () => {
    const stored = Array.from({ length: 601 }, (_, second) => fix(42, second * 1000));
    const { storage, fixture, page } = setup((url) => (url.endsWith('/trace/1') ? Promise.resolve(json(stored)) : pending));
    storage.setCurrentRunId(1);
    fixture.detectChanges();
    await settle();
    storage.addValue(topics.gpsLocation(), liveFix(42, 601_000));

    expect(page.trace()).toEqual([...stored.slice(1), fix(42, 601_000)]);
  });

  it("keeps the selected track's laps as they were when scylla resends them unchanged with another track's", () => {
    const { storage, page } = setup();
    storage.setCurrentRunId(1);
    storage.setTracks([track(7), track(8)]);
    page.selectedTrackId.set(7);
    storage.setLiveLaps({ runId: 1, laps: { 7: [...laps] }, live: {} });
    const shown = page.laps();
    storage.setLiveLaps({ runId: 1, laps: { 7: [...laps], 8: laps }, live: {} });

    expect(page.laps()).toBe(shown);
  });

  it("keeps the selected track's live lap apart from its laps, which the live lap's progress leaves as they were", () => {
    const { storage, page } = setup();
    storage.setCurrentRunId(1);
    storage.setTracks([track(7), track(8)]);
    page.selectedTrackId.set(7);
    storage.setLiveLaps({ runId: 1, laps: { 7: laps }, live: { 7: liveLap(72500, 80000), 8: liveLap(0, 80000) } });
    const shown = page.laps();

    expect(page.live()).toMatchObject(liveLap(72500, 80000));

    storage.setLiveLaps({ runId: 1, laps: { 7: [...laps] }, live: { 7: liveLap(72500, 81000) } });

    expect(page.laps()).toBe(shown);
    expect(page.live()).toMatchObject(liveLap(72500, 81000));

    storage.setLiveLaps({ runId: 2, laps: {}, live: { 7: liveLap(72500, 81000) } });

    expect(page.live()).toBeNull();
  });

  it('reads what an older scylla leaves out of a lap as missing, and no lap as live', () => {
    const { storage, fixture, page } = setup();
    storage.setCurrentRunId(1);
    storage.setTracks([placed]);
    page.selectedTrackId.set(7);
    page.columns.set(showing(...OPTIONAL_COLUMNS));
    storage.setLiveLaps({
      runId: 1,
      laps: { 7: [{ startMs: 0, endMs: 72500, durationMs: 72500 }] }
    } as unknown as RunLaps);
    page.toggleTick(0);
    fixture.detectChanges();

    const rows = [...fixture.nativeElement.querySelectorAll('map-laps-table tbody tr')] as HTMLTableRowElement[];
    const cells = rows.map((row) => [...row.cells].map((cell) => cell.textContent?.trim()));
    expect(cells).toEqual([['', '1', '01:12.50', '—', 'Best lap 00:00.00', '—', '—', '—', '—']]);
    expect(page.live()).toBeNull();
    expect(page.colorScale()).toBeNull();
  });

  it('shows the live laps of the selected track on the current run only', () => {
    const { storage, page } = setup();
    storage.setCurrentRunId(1);
    storage.setTracks([track(7), track(8)]);
    page.selectedTrackId.set(7);

    storage.setLiveLaps({ runId: 1, laps: { 8: laps }, live: {} });
    expect(page.laps()).toEqual([]);

    storage.setLiveLaps({ runId: 2, laps: { 7: laps }, live: {} });
    expect(page.laps()).toEqual([]);

    storage.setLiveLaps({ runId: 1, laps: { 7: laps, 8: [] }, live: {} });
    expect(page.laps()).toEqual(laps);
  });
});

describe('MapComponent GPS staleness', () => {
  // The browser's clock, at 0 when the page opens; fixes keep the car's, which staleness never reads
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(0);
  });
  afterEach(() => vi.useRealTimers());

  const opened = () => {
    const view = setup();
    view.storage.setCurrentRunId(1);
    view.fixture.detectChanges();
    const sendFix = (lat: number, timeMs: number) => view.storage.addValue(topics.gpsLocation(), liveFix(lat, timeMs));
    const gps = () => ({ staleForMs: view.page.gpsStaleForMs(), stale: view.page.gpsStale() });
    return { ...view, sendFix, gps };
  };

  it('stays fresh, stale for 0 ms, while fixes keep coming', () => {
    const { sendFix, gps } = opened();
    [1000, 1500, 2000, 2500, 3000].forEach((timeMs) => {
      vi.advanceTimersByTime(500);
      sendFix(42, timeMs);
    });
    vi.advanceTimersByTime(1000);

    expect(gps()).toEqual({ staleForMs: 0, stale: false });
  });

  it('goes stale once no fix has come for over 2 s, counting from the last one', () => {
    const { sendFix, gps } = opened();
    vi.advanceTimersByTime(1000);
    sendFix(42, 1000);
    vi.advanceTimersByTime(2000);

    expect(gps()).toEqual({ staleForMs: 0, stale: false });

    vi.advanceTimersByTime(250);

    expect(gps()).toEqual({ staleForMs: 2250, stale: true });
  });

  it('is fresh again the moment the next fix comes', () => {
    const { sendFix, gps } = opened();
    vi.advanceTimersByTime(5100);
    sendFix(42, 1000);

    expect(gps()).toEqual({ staleForMs: 0, stale: false });
  });

  it('counts from when the page opened until a fix comes, as for a car parked with its GPS off', () => {
    const { gps } = opened();
    vi.advanceTimersByTime(2250);

    expect(gps()).toEqual({ staleForMs: 2250, stale: true });
  });

  it("goes stale on fixes the trace skips: a receiver without a fix's (0, 0), and a fix no newer than the last", () => {
    const { storage, sendFix, gps } = opened();
    sendFix(42, 1000);
    vi.advanceTimersByTime(3000);
    storage.addValue(topics.gpsLocation(), { values: ['0', '0'], time: '1500', unit: 'deg' });
    sendFix(42, 1000);

    expect(gps()).toEqual({ staleForMs: 3000, stale: true });
  });

  it('grays the car while GPS is stale, and turns it red again with the next fix', () => {
    const { map, sendFix } = opened();
    const setData = vi.fn();
    map.onMapLoaded(fakeMap({ getSource: (id: string) => (id === 'car' ? { setData } : undefined) }));
    const carStale = () => {
      TestBed.tick();
      return setData.mock.lastCall?.[0].features[0]?.properties.stale;
    };
    sendFix(42, 1000);

    expect(carStale()).toBe(false);

    vi.advanceTimersByTime(2250);

    expect(carStale()).toBe(true);

    sendFix(42.0001, 3250);

    expect(carStale()).toBe(false);
  });

  it('keeps counting through a new run, as GPS that was off is still off', () => {
    const { storage, gps } = opened();
    vi.advanceTimersByTime(3000);
    storage.setCurrentRunId(2);

    expect(gps()).toEqual({ staleForMs: 3000, stale: true });
  });
});

describe('MapComponent sidebar', () => {
  type Shown = Awaited<ReturnType<typeof shown>>;
  /** The page with `tracks`, `id` selected, rendered and settled, so the Aria tabs have registered */
  const shown = async (tracks: Track[], id: number | null = 7, respond?: (url: string) => Promise<Response>) => {
    const view = setup(respond);
    view.storage.setTracks(tracks);
    view.page.selectedTrackId.set(id);
    view.fixture.autoDetectChanges();
    await view.fixture.whenStable();
    const tabs = await TestbedHarnessEnvironment.loader(view.fixture).getHarness(TabsHarness);
    const selectedTab = async () => (await tabs.getSelectedTab())?.getTitle();
    const openTab = async (title: string) => {
      await tabs.selectTab({ title });
      await view.fixture.whenStable();
    };
    /** The text of the selected tab's panel */
    const panel = () => view.fixture.nativeElement.querySelector('[role="tabpanel"]:not([inert])')?.textContent ?? '';
    return { ...view, tabs, selectedTab, openTab, panel };
  };

  it('heads the sidebar with Track and Laps tabs, Track first', async () => {
    const { tabs } = await shown([placed]);
    const titles = await Promise.all((await tabs.getTabs()).map((tab) => tab.getTitle()));

    expect(titles).toEqual(['Track', 'Laps']);
  });

  it('ends the header row with View options', async () => {
    const { fixture } = await shown([placed]);
    const lastInHeader = fixture.nativeElement.querySelector('[role="tablist"]').parentElement.lastElementChild;

    expect(lastInHeader?.querySelector('button')?.getAttribute('aria-label')).toBe('View options');
  });

  it('opens on Laps, with nothing in it yet, while the saved track is still to come', async () => {
    const { storage, fixture, selectedTab, panel } = await shown([]);

    expect(await selectedTab()).toBe('Laps');
    expect(panel().trim()).toBe('');

    // it has been deleted since
    storage.setTracks([track(8)]);
    await fixture.whenStable();

    expect(await selectedTab()).toBe('Track');
  });

  it('opens on Track once scylla has sent its laps with no tracks, as after the only one is deleted', async () => {
    const { storage, fixture, selectedTab } = await shown([]);
    storage.setLiveLaps({ runId: 1, laps: {}, live: {} });
    await fixture.whenStable();

    expect(await selectedTab()).toBe('Track');
  });

  it("can be widened only while the laps table's columns need more than its normal width", async () => {
    const { fixture, page } = await shown([placed]);
    const handle = () => fixture.nativeElement.querySelector('[role="separator"][aria-label="Sidebar width"]');

    expect(handle()).toBeNull();

    page.columns.set(showing(...OPTIONAL_COLUMNS));
    await fixture.whenStable();

    expect(handle()).not.toBeNull();
  });

  it.each([
    ['Laps', 'the selected track has a start line', [placed], 7],
    ['Track', 'the selected track has no start line', [track(7)], 7],
    ['Track', 'no track is selected', [placed], null]
  ])('opens on %s when %s', async (title, _, tracks, id) => {
    const { selectedTab } = await shown(tracks, id);

    expect(await selectedTab()).toBe(title);
  });

  it('holds the track and its timing lines on the Track tab, and the laps on the Laps tab', async () => {
    const { storage, openTab, panel } = await shown([placed]);
    storage.setCurrentRunId(1);
    storage.setLiveLaps({ runId: 1, laps: { 7: laps }, live: {} });
    await openTab('Track');

    expect(panel()).toContain('Timing lines');
    expect(panel()).not.toContain('01:12.50');

    await openTab('Laps');

    expect(panel()).toContain('01:12.50');
    expect(panel()).not.toContain('Timing lines');
  });

  it('goes to the Laps tab once the start line is placed, and back to Track once it is cleared', async () => {
    const { storage, fixture, selectedTab } = await shown([track(7)]);
    storage.setTracks([placed]);
    await fixture.whenStable();

    expect(await selectedTab()).toBe('Laps');

    storage.setTracks([track(7)]);
    await fixture.whenStable();

    expect(await selectedTab()).toBe('Track');
  });

  it('keeps the tab picked while the start line moves or another track with one is selected', async () => {
    const { storage, page, fixture, openTab, selectedTab } = await shown([placed, { ...placed, id: 8 }]);
    await openTab('Track');
    storage.setTracks([
      { ...placed, startLine: { ...placed.startLine!, b: { lat: 42.002, lon: -84 } } },
      { ...placed, id: 8 }
    ]);
    page.selectedTrackId.set(8);
    await fixture.whenStable();

    expect(await selectedTab()).toBe('Track');
  });

  it('moves focus to the Laps tab when it opens on its own, as placing the start line from the Track tab does', async () => {
    const { storage, fixture } = await shown([track(7)]);
    fixture.nativeElement.querySelector('button[aria-label="Place start line"]').focus();
    storage.setTracks([placed]);
    await fixture.whenStable();

    expect(document.activeElement?.getAttribute('role')).toBe('tab');
    expect(document.activeElement?.textContent?.trim()).toBe('Laps');
  });

  it("leaves focus where it is when the tab changes on its own while focus isn't in the sidebar", async () => {
    const { storage, fixture } = await shown([track(7)]);
    const outside = document.body.appendChild(document.createElement('button'));
    outside.focus();
    storage.setTracks([placed]);
    await fixture.whenStable();

    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it("shows the map key with its braking point entry while the focus lap's braking points are drawn, and no key otherwise", async () => {
    const braked = { ...laps[0], startMs: 72_500, endMs: 145_000, brakingPoints: [fix(42, 80_000)] };
    const { page, storage, fixture } = await shown([placed], 7, answerLaps([laps[0], braked]));
    const key = () => fixture.nativeElement.querySelector('map-canvas ~ map-key')?.textContent?.trim() || null;
    storage.setCurrentRunId(1);
    storage.setLiveLaps({ runId: 1, laps: { 7: [laps[0], braked] }, live: {} });

    expect(key()).toBeNull();

    // a lap without braking points, as from a scylla without them or a car not sending the brake pressure
    tick(page, [0]);
    await fixture.whenStable();

    expect(key()).toBeNull();

    tick(page, [0, 72_500]);
    await fixture.whenStable();
    await settle();
    await fixture.whenStable();

    expect(key()).toBe('Braking point');
  });

  it('hides the map key while a line is placed, as the banner that says what to click goes there', async () => {
    const { page, fixture } = await shown([placed]);
    const key = () => fixture.nativeElement.querySelector('map-key');

    expect(key()).not.toBeNull();

    page.placing.set(LINES[0]);
    await fixture.whenStable();

    expect(key()).toBeNull();
  });

  it('says GPS is stale over both tabs', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const { storage, fixture, openTab, panel } = await shown([placed]);
    storage.setCurrentRunId(1);
    vi.advanceTimersByTime(3000);
    const banner = () => fixture.nativeElement.querySelector('map-stale-banner').textContent;
    for (const title of ['Laps', 'Track']) {
      await openTab(title);

      expect(banner()).toContain('No GPS for 3 s');
      expect(panel()).not.toContain('No GPS');
    }
    vi.useRealTimers();
  });

  // Placing a line stays on the tab it starts from, Laps during a live run: the map's banner says what to do.
  const first = { lat: 42, lon: -84.001 };
  const placingFrom: [string, string, (view: Shown) => Promise<void>][] = [
    ['the right-click menu on the Laps tab', 'Laps', async ({ page }) => page.placeFrom(LINES[1], first)],
    [
      "the Track tab's Place button",
      'Track',
      async ({ page, openTab }) => {
        await openTab('Track');
        page.togglePlacing(LINES[1]);
        page.placeEnd(first);
      }
    ]
  ];
  it.each(placingFrom)('stays on the tab a line is placed from, %s, through its save', async (_, title, start) => {
    const view = await shown([placed], 7, () => Promise.resolve(json(placed)));
    await start(view);
    await view.fixture.whenStable();

    expect(await view.selectedTab()).toBe(title);

    view.page.placeEnd({ lat: 42, lon: -84 });
    await settle();
    await view.fixture.whenStable();

    expect(view.calls(/\/tracks\/edit\//)).toHaveLength(1);
    expect(await view.selectedTab()).toBe(title);
  });

  it.each(placingFrom)('stays on the tab a line is placed from, %s, when Esc cancels it', async (_, title, start) => {
    const view = await shown([placed]);
    await start(view);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await view.fixture.whenStable();

    expect(view.page.placing()).toBeNull();
    expect(await view.selectedTab()).toBe(title);
  });

  // Esc closes menus, the delete confirm and fields on the page too, and the page's Esc sees them all.
  it('leaves the tab alone on an Esc while nothing is being placed', async () => {
    const { fixture, openTab, selectedTab } = await shown([placed]);
    await openTab('Track');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await fixture.whenStable();

    expect(await selectedTab()).toBe('Track');
  });

  it('keeps the © OpenStreetMap link on the map, outside the tabs', async () => {
    const { fixture } = await shown([placed]);
    const link = fixture.nativeElement.querySelector('map-canvas ~ a[href="https://www.openstreetmap.org/copyright"]');

    expect(link?.textContent).toContain('© OpenStreetMap contributors');
  });
});

describe('MapComponent map', () => {
  const selected = (tracks: Track[], respond?: (url: string) => Promise<Response>) => {
    const view = setup(respond);
    view.storage.setTracks(tracks);
    view.page.selectedTrackId.set(7);
    return view;
  };

  it('keeps the same selected track when scylla resends unchanged tracks', () => {
    const { storage, page } = selected([track(7), track(8)]);
    const shown = page.selectedTrack();
    storage.setTracks([track(7), track(8)]);

    expect(page.selectedTrack()).toBe(shown);
  });

  it('stops placing when another track is selected', () => {
    const { page } = selected([track(7), track(8)]);
    page.togglePlacing(LINES[0]);
    page.selectedTrackId.set(8);

    expect(page.placing()).toBeNull();
  });

  it('stops placing when the selected track is deleted', () => {
    const { storage, page } = selected([track(7), track(8)]);
    page.togglePlacing(LINES[0]);
    storage.setTracks([track(8)]);

    expect(page.selectedTrack()).toBeNull();
    expect(page.placing()).toBeNull();
  });

  it('stops placing on Escape', () => {
    const { page } = selected([track(7)]);
    page.togglePlacing(LINES[0]);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

    expect(page.placing()).toBeNull();
  });

  const loadMap = (view: ReturnType<typeof selected>, coverage?: [number, number, number, number]) => {
    const fitBounds = vi.fn();
    view.map.onMapLoaded(
      fakeMap({ getSource: (id: string) => (id === 'basemap' && coverage ? { bounds: coverage } : undefined), fitBounds })
    );
    return fitBounds;
  };

  it('opens on the area the offline map covers while there is no trace', () => {
    const fitBounds = loadMap(selected([]), [-84.6, 41.8, -70.7, 43.7]);

    expect(fitBounds).toHaveBeenCalledExactlyOnceWith([-84.6, 41.8, -70.7, 43.7], expect.anything());
  });

  it("frames a selected track's lines while there is no trace, from far enough out to show the roads around", () => {
    const view = selected([track(8), placed]);
    view.page.selectTrack(track(8));
    const fitBounds = loadMap(view);
    TestBed.tick();
    view.page.selectTrack(placed);
    TestBed.tick();

    expect(view.page.selectedTrackId()).toBe(7);
    expect(fitBounds).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({ maxZoom: 17 }));
    expect(fitBounds.mock.lastCall?.[0].toArray()).toEqual([
      [-84, 42],
      [-84, 42.001]
    ]);
  });

  // The trace is then all where the car stands
  it('frames a car parked for longer than the trace goes back with the course around it', async () => {
    const parked = [fix(42, 1000), fix(42.00001, 2000)];
    const { storage, fixture, map } = setup((url) => (url.endsWith('/trace/1') ? Promise.resolve(json(parked)) : pending));
    const fitBounds = vi.fn();
    map.onMapLoaded(fakeMap({ fitBounds }));
    storage.setCurrentRunId(1);
    fixture.detectChanges();
    await settle();

    expect(fitBounds).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ maxZoom: 17 }));
  });

  it("frames the trace again as the car goes behind the map key, half a zoom level out at least, so a first lap doesn't move the map with every fix", () => {
    const view = selected([track(7)]);
    const fitBounds = vi.fn();
    let y = 300;
    view.map.onMapLoaded(
      fakeMap({ fitBounds, getBounds: () => ({ contains: () => true }), getZoom: () => 17, project: () => ({ x: 100, y }) })
    );
    view.storage.setCurrentRunId(1);
    view.fixture.detectChanges();
    const drive = (timeMs: number) => view.storage.addValue(topics.gpsLocation(), liveFix(42 + timeMs / 1e7, timeMs));
    drive(1000);
    fitBounds.mockClear();
    drive(2000);

    expect(fitBounds).not.toHaveBeenCalled();

    y = 80;
    drive(3000);

    expect(fitBounds).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({ maxZoom: 16.5 }));
  });

  it('stops framing the trace once the user zooms by the wheel, which can start without saying so', () => {
    const view = selected([track(7)]);
    const handlers = new Map<string, (event: unknown) => void>();
    const fitBounds = vi.fn();
    view.map.onMapLoaded(
      fakeMap({ on: (type: string, handler: (event: unknown) => void) => handlers.set(type, handler), fitBounds })
    );
    view.storage.setCurrentRunId(1);
    view.fixture.detectChanges();
    view.storage.addValue(topics.gpsLocation(), liveFix(42, 1000));
    fitBounds.mockClear();
    handlers.get('wheel')?.({});
    handlers.get('resize')?.({});

    expect(fitBounds).not.toHaveBeenCalled();
  });

  it('comes back with the ticks and the sort it was left with, on the same run and track', () => {
    const runLaps = [lap(0, 40_000), lap(40_000, 79_000), lap(79_000, 120_000)];
    const reopen = () => {
      const fixture = TestBed.createComponent(MapComponent);
      return { fixture, page: fixture.debugElement.injector.get(MapPageService) };
    };
    const { storage, fixture, page } = selected([placed]);
    storage.setCurrentRunId(1);
    storage.setLiveLaps({ runId: 1, laps: { 7: runLaps }, live: {} });
    page.toggleTick(0);
    page.toggleTick(79_000);
    page.lapSort.set({ column: 'time', direction: 'ascending' });
    fixture.detectChanges();
    fixture.destroy();
    const back = reopen();

    expect(back.page.ticked()).toEqual([0, 79_000]);
    expect(back.page.lapSort()).toEqual({ column: 'time', direction: 'ascending' });

    back.fixture.destroy();
    storage.setCurrentRunId(2);
    storage.setLiveLaps({ runId: 2, laps: { 7: runLaps }, live: {} });

    expect(reopen().page.ticked()).toEqual([]);
  });

  it('comes back with the ticks it was left with once the socket is back, if it was down', () => {
    const { storage, fixture, page } = selected([placed]);
    storage.setCurrentRunId(1);
    storage.setLiveLaps({ runId: 1, laps: { 7: [lap(0, 40_000), lap(40_000, 79_000)] }, live: {} });
    page.toggleTick(0);
    fixture.detectChanges();
    fixture.destroy();
    storage.setCurrentRunId(undefined);
    const back = TestBed.createComponent(MapComponent).debugElement.injector.get(MapPageService);

    expect(back.ticked()).toEqual([]);

    storage.setCurrentRunId(1);

    expect(back.ticked()).toEqual([0]);
  });

  it("leaves the map where it is as a track is selected once there's a trace", () => {
    const view = selected([track(7), { ...placed, id: 8 }]);
    const fitBounds = loadMap(view);
    view.storage.setCurrentRunId(1);
    view.fixture.detectChanges();
    view.storage.addValue(topics.gpsLocation(), liveFix(42, 1000));
    fitBounds.mockClear();
    view.page.selectTrack({ ...placed, id: 8 });
    TestBed.tick();

    expect(fitBounds).not.toHaveBeenCalled();
  });

  it("opens on the saved track's lines, with the columns, sidebar width and coloring saved with it", () => {
    saveView({ trackId: 7, columns: showing('energy', 'delta', 'maxPackTemp'), sidebarPx: 400, colorBy: 'hv' });
    const view = setup();
    const fitBounds = loadMap(view);
    TestBed.tick();
    // scylla sends the tracks after the page opens
    view.storage.setTracks([placed]);
    TestBed.tick();

    expect(view.page.selectedTrack()).toEqual(placed);
    expect(fitBounds.mock.lastCall?.[0].toArray()).toEqual([
      [-84, 42],
      [-84, 42.001]
    ]);
    expect(view.page.shownColumns()).toEqual(['energy', 'delta', 'maxPackTemp']);
    expect(view.page.sidebarPx()).toBe(400);
    expect(view.page.colorBy()).toBe('hv');
  });

  it('saves the view as it changes', () => {
    const { fixture, page } = selected([placed, track(8)]);
    page.selectTrack(track(8));
    page.columns.set(showing('energy', 'delta', 'whPerKm'));
    page.sizeSidebar(400);
    page.colorBy.set('off');
    fixture.detectChanges();

    expect(loadView()).toEqual({
      trackId: 8,
      columns: showing('energy', 'delta', 'whPerKm'),
      sidebarPx: 400,
      colorBy: 'off'
    });
  });

  it("frames the trace again as the map's size changes, until the user moves the map", () => {
    const view = selected([track(7)]);
    const fitBounds = loadMap(view);
    view.storage.setCurrentRunId(1);
    view.fixture.detectChanges();
    view.storage.addValue(topics.gpsLocation(), liveFix(42, 1000));
    fitBounds.mockClear();
    view.page.mapResized();

    expect(fitBounds).toHaveBeenCalledOnce();

    view.page.stopFollowing();
    view.page.mapResized();

    expect(fitBounds).toHaveBeenCalledOnce();
  });

  it('saves the line placed by two map clicks where they were clicked, and only that line', () => {
    const { calls, map, page } = selected([track(7)]);
    const clicks: ((event: { lngLat: { lng: number; lat: number } }) => void)[] = [];
    map.onMapLoaded(
      fakeMap({ on: (type: string, handler: (typeof clicks)[number]) => type === 'click' && clicks.push(handler) })
    );
    page.togglePlacing(LINES[0]);
    clicks[0]({ lngLat: { lng: -84, lat: 42 } });
    clicks[0]({ lngLat: { lng: -84, lat: 42.001 } });

    expect(calls(/\/tracks\//)).toEqual([
      [
        expect.stringMatching(/\/tracks\/edit\/7\/start$/),
        { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(placed.startLine) }
      ]
    ]);
  });

  it('draws the line being placed from its first end to the cursor, and redraws nothing as the cursor moves otherwise', () => {
    const { map, page } = selected([track(7)]);
    const setData = vi.fn();
    map.onMapLoaded(fakeMap({ getSource: (id: string) => (id === 'draft' ? { setData } : undefined) }));
    const moveTo = (lat: number) => {
      page.cursor.set({ point: { lat, lon: -84 }, fix: null });
      TestBed.tick();
    };
    TestBed.tick();
    setData.mockClear();
    moveTo(42);
    moveTo(42.0005);

    expect(setData).not.toHaveBeenCalled();

    page.togglePlacing(LINES[0]);
    page.placeEnd({ lat: 42, lon: -84 });
    moveTo(42.001);

    expect(setData.mock.lastCall?.[0].features.map(({ geometry }: { geometry: unknown }) => geometry)).toContainEqual({
      type: 'LineString',
      coordinates: [
        [-84, 42],
        [-84, 42.001]
      ]
    });
  });

  it("draws the right-clicked point while its menu is open, where the line's first end would go", async () => {
    const { fixture, map } = selected([track(7)]);
    const setData = vi.fn();
    const handlers = new Map<string, (event: unknown) => void>();
    const canvas = document.createElement('canvas');
    map.onMapLoaded(
      fakeMap({
        getSource: (id: string) => (id === 'draft' ? { setData } : undefined),
        getCanvas: () => canvas,
        on: (type: string, handler: (event: unknown) => void) => handlers.set(type, handler)
      })
    );
    fixture.autoDetectChanges();
    await fixture.whenStable();
    const drawn = () => setData.mock.lastCall?.[0].features.map(({ geometry }: { geometry: unknown }) => geometry);
    handlers.get('contextmenu')?.({ lngLat: { lng: -84, lat: 42 }, originalEvent: new MouseEvent('contextmenu') });
    await fixture.whenStable();

    expect(drawn()).toEqual([{ type: 'Point', coordinates: [-84, 42] }]);

    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await fixture.whenStable();

    expect(drawn()).toEqual([]);
  });

  it("finds the trace under the cursor only as far back as it's drawn, the last 1.5 km", () => {
    const { storage, fixture, page } = selected([]);
    const map = { project: ({ lat, lon }: Coordinate) => ({ x: lon * 1e5, y: -lat * 1e5 }) } as unknown as MapLibreMap;
    storage.setCurrentRunId(1);
    fixture.detectChanges();
    // About 1.1 km apart, half a minute each
    [42, 42.01, 42.02, 42.03].forEach((lat, index) => storage.addValue(topics.gpsLocation(), liveFix(lat, index * 30_000)));
    const under = (lat: number) => page.cursorAt(map, { lat, lon: -84 }).fix?.lat;

    expect(under(42.03)).toBe(42.03);
    expect(under(42.01)).toBe(42.01);
    expect(under(42)).toBeUndefined();
  });

  // Their lines run along each other, so the nearest of the two would change with every pixel, and the time with it
  it("finds the newer lap's line under the cursor while comparing, though the older's is a hair nearer", async () => {
    const west = (fixes: Fix[]) => fixes.map((at) => ({ ...at, lon: at.lon - 0.00001 }));
    const stored = [fix(42, 0), fix(42.0003, 1000), ...west([fix(42.0003, 2000), fix(42, 3000)])];
    const { storage, fixture, page } = selected([placed], (url) =>
      url.endsWith('/trace/1') ? Promise.resolve(json(stored)) : pending
    );
    const map = { project: ({ lat, lon }: Coordinate) => ({ x: lon * 1e5, y: -lat * 1e5 }) } as unknown as MapLibreMap;
    storage.setCurrentRunId(1);
    storage.setLiveLaps({ runId: 1, laps: { 7: [lap(0, 1000), lap(2000, 3000)] }, live: {} });
    tick(page, [0, 2000]);
    fixture.detectChanges();
    await settle();

    expect(page.cursorAt(map, { lat: 42.0001, lon: -84 }).fix?.timeMs).toBeCloseTo(2667, 0);
  });

  // The ticked lap's line often runs across the timing line: its readout would cover the track there
  it("says where a timing line's end is dragged to, not the lap under it", async () => {
    const stored = [fix(42.0004, 0), fix(42.0006, 1000)];
    const { storage, fixture, map, page } = selected([placed], (url) =>
      url.endsWith('/trace/1') ? Promise.resolve(json(stored)) : pending
    );
    storage.setCurrentRunId(1);
    storage.setLiveLaps({ runId: 1, laps: { 7: [lap(0, 1000)] }, live: {} });
    tick(page, [0]);
    map.onMapLoaded(fakeMap());
    fixture.detectChanges();
    await settle();
    const [end] = vi.mocked(Marker.prototype.addTo).mock.contexts as Marker[];
    end.setLngLat([-84, 42.0005]).fire('drag');

    expect(page.cursor()).toEqual({ point: { lat: 42.0005, lon: -84 }, fix: null });
  });

  it("has no cursor on the map once the map moves under it or the pointer is over a marker, such as a timing line's end", () => {
    const { map, page } = selected([track(7)]);
    const handlers = new Map<string, (event: unknown) => void>();
    map.onMapLoaded(fakeMap({ on: (type: string, handler: (event: unknown) => void) => handlers.set(type, handler) }));
    const marker = document.createElement('div');
    marker.className = 'maplibregl-marker';
    const moveOver = (target: Element) => {
      const event = new MouseEvent('mousemove');
      Object.defineProperty(event, 'target', { value: target });
      handlers.get('mousemove')?.({ lngLat: { lng: -84, lat: 42 }, originalEvent: event });
    };
    moveOver(document.createElement('canvas'));

    expect(page.cursor()).toEqual({ point: { lat: 42, lon: -84 }, fix: null });

    // a pan's start, and its end once it has coasted on past the pointer
    for (const type of ['movestart', 'moveend']) {
      moveOver(document.createElement('canvas'));
      handlers.get(type)?.({});

      expect(page.cursor()).toBeNull();
    }

    moveOver(document.createElement('canvas'));
    moveOver(marker.appendChild(document.createElement('span')));

    expect(page.cursor()).toBeNull();
  });

  // MapLibre's own drag takes any button, so a right drag would move the end, and could leave it stuck to the pointer.
  it("moves a line's end only on a left drag, as only a left press on it reaches the map", () => {
    const view = selected([placed]);
    const container = document.createElement('div');
    vi.spyOn(Marker.prototype, 'addTo').mockImplementation(function (this: Marker) {
      container.appendChild(this.getElement());
      return this;
    });
    loadMap(view);
    TestBed.tick();
    const reached: number[] = [];
    container.addEventListener('mousedown', ({ button }) => reached.push(button));
    const end = container.firstElementChild;
    [2, 1, 0].forEach((button) => end?.dispatchEvent(new MouseEvent('mousedown', { button, bubbles: true })));

    expect(container.children.length).toBe(2);
    expect(reached).toEqual([0]);
  });
});
