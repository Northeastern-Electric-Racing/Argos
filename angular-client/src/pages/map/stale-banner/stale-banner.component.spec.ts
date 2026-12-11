import { LiveAnnouncer } from '@angular/cdk/a11y';
import { TestBed } from '@angular/core/testing';
import Storage from 'src/services/storage.service';
import { topics } from 'src/utils/topic.utils';
import { MapPageService } from '../map-page.service';
import { laps, liveFix, liveLap, pending, placed } from '../map.testing';
import StaleBannerComponent from './stale-banner.component';

describe('StaleBannerComponent', () => {
  // The browser's clock, at 0 when the page opens with no fix
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(0);
  });
  afterEach(() => vi.useRealTimers());

  /** The banner on a map page with track `id` selected on run 1, a lap being driven on track 7 unless `live` is false */
  const opened = async (id: number | null = 7, live = true) => {
    vi.spyOn(window, 'fetch').mockImplementation(() => pending);
    TestBed.configureTestingModule({ providers: [MapPageService] });
    const storage = TestBed.inject(Storage);
    storage.setCurrentRunId(1);
    storage.setTracks([placed]);
    storage.setLiveLaps({ runId: 1, laps: { 7: laps }, live: live ? { 7: liveLap(72_500, 73_000) } : {} });
    TestBed.inject(MapPageService).selectedTrackId.set(id);
    const announce = vi.spyOn(TestBed.inject(LiveAnnouncer), 'announce');
    const fixture = TestBed.createComponent(StaleBannerComponent);
    fixture.autoDetectChanges();
    await fixture.whenStable();
    const wait = async (ms: number) => {
      vi.advanceTimersByTime(ms);
      await fixture.whenStable();
    };
    const sendFix = async () => {
      storage.addValue(topics.gpsLocation(), liveFix(42, 1000));
      await fixture.whenStable();
    };
    // Its words, after its icon's name
    const text = (): string =>
      fixture.nativeElement.textContent
        .trim()
        .replace(/^warning/, '')
        .replace(/\s+/g, ' ');
    return { storage, fixture, announce, wait, sendFix, text };
  };

  it('says "No GPS for N s" and "Δ best paused", counting the seconds, until the next fix comes', async () => {
    const { wait, sendFix, text } = await opened();

    expect(text()).toBe('');

    await wait(2250);

    expect(text()).toBe('No GPS for 2 s, Δ best paused');

    await wait(2000);

    expect(text()).toContain('No GPS for 4 s');

    await sendFix();

    expect(text()).toBe('');
  });

  it('counts in minutes past the first, with no Δ best to pause, as between runs with the car off', async () => {
    const { wait, text } = await opened(7, false);
    await wait(150_000);

    expect(text()).toBe('No GPS for 2 min');
  });

  it('shows with no track selected too, as the map is just as old', async () => {
    const { wait, text } = await opened(null);
    await wait(3000);

    expect(text()).toBe('No GPS for 3 s');
  });

  it("says it's the connection, not the car's GPS, while the socket is down", async () => {
    const { storage, fixture, announce, wait, text } = await opened();
    storage.setCurrentRunId(undefined);
    await wait(3000);

    expect(text()).toBe('No connection for 3 s, Δ best paused');
    expect(announce).toHaveBeenLastCalledWith('No connection, Δ best paused', expect.any(Number));

    storage.setCurrentRunId(1);
    await fixture.whenStable();

    expect(text()).toContain('No GPS for 3 s');
  });

  it('tells screen readers once that GPS is stale, not every second it counts', async () => {
    const { announce, wait } = await opened();
    await wait(2250);
    await wait(2000);

    expect(announce).toHaveBeenCalledExactlyOnceWith('No GPS, Δ best paused', expect.any(Number));
  });

  it('tells screen readers again when GPS comes back and drops again', async () => {
    const { announce, wait, sendFix } = await opened();
    await wait(2250);
    await sendFix();
    await wait(2250);

    expect(announce).toHaveBeenCalledTimes(2);
  });
});
