import { TestBed } from '@angular/core/testing';
import Storage from 'src/services/storage.service';
import { LapDetail, LapProfile, LapRanges, LiveLap, TimedLap } from 'src/utils/types.utils';
import { vi } from 'vitest';
import { ColorBy, MapPageService } from './map-page.service';
import { fix, json, lap, lapDetail, liveLap, pending, placed, settle, tick } from './map.testing';

/**
 * Fixtures for the specs of what Color by changes (its scale, the lines, the map key and its menu): laps on track 7
 * whose profiles have speeds and HV powers, and the map page with them ticked.
 */

/** A completed lap with what scylla sends of it only once it's ticked */
type DrivenLap = TimedLap & Partial<LapDetail>;

/** A profile sampled each second, with these speeds and HV powers */
export const profile = (speedKmh: (number | null)[], hvPowerKw = speedKmh): LapProfile => ({
  stepM: 10,
  elapsedMs: speedKmh.map((_, index) => index * 1000),
  energyWh: speedKmh.map(() => null),
  packTempC: speedKmh.map(() => null),
  speedKmh,
  hvPowerKw
});

export const lap1 = { ...lap(0, 4_000), profile: profile([0, 25, 50, 75, 100], [-10, 0, 10, 20, 30]) };
export const lap2 = { ...lap(4_000, 8_000), profile: profile([50, 50, 50, 50, 50], [5, 5, 5, 5, 5]) };
// 1 km/h apart but for the last sample, where one brakes later, so 40
export const steady = { ...lap(0, 4_000), profile: profile(Array(40).fill(50)) };
export const lateBraking = { ...lap(4_000, 8_000), profile: profile([...Array(39).fill(51), 90]) };
export const live: LiveLap = { ...liveLap(8_000, 10_000), profile: profile([10, 40, 30]) };

/** The lowest and highest of the laps' samples, as scylla sends them */
const rangeOf = (laps: DrivenLap[], field: keyof LapRanges): [number, number] | null => {
  const values = laps.flatMap(({ profile }) => profile?.[field] ?? []).filter((value) => value !== null);
  return values.length > 0 ? [Math.min(...values), Math.max(...values)] : null;
};

/**
 * Track 7's completed laps `runLaps` and its `live` lap on run 1, with GPS at `seconds`, `colorBy` chosen and `ticked`
 * ticked, as the map page has them, those ticked `loaded` or not
 */
export const setup = async ({
  ticked,
  colorBy = 'speed',
  seconds = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
  runLaps = [lap1, lap2],
  liveLapNow = live,
  loaded = true
}: {
  ticked: number[];
  colorBy?: ColorBy;
  seconds?: number[];
  runLaps?: DrivenLap[];
  liveLapNow?: LiveLap;
  loaded?: boolean;
}) => {
  const trace = seconds.map(fix);
  vi.spyOn(window, 'fetch').mockImplementation((url) => {
    if (String(url).endsWith('/trace/1')) return Promise.resolve(json(trace));
    const lap = runLaps.find(({ startMs, endMs }) => String(url).endsWith(`/laps/1/${startMs}/${endMs}`));
    return lap && loaded ? Promise.resolve(json({ ...lapDetail(trace), ...lap })) : pending;
  });
  TestBed.configureTestingModule({ providers: [MapPageService] });
  const storage = TestBed.inject(Storage);
  storage.setCurrentRunId(1);
  storage.setTracks([placed]);
  const ranges = { speedKmh: rangeOf(runLaps, 'speedKmh'), hvPowerKw: rangeOf(runLaps, 'hvPowerKw') };
  storage.setLiveLaps({ runId: 1, laps: { 7: runLaps }, ranges: { 7: ranges }, live: { 7: liveLapNow } });
  const page = TestBed.inject(MapPageService);
  page.selectedTrackId.set(7);
  tick(page, ticked);
  page.colorBy.set(colorBy);
  TestBed.tick();
  await settle();
  return page;
};
