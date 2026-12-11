import { TestBed } from '@angular/core/testing';
import Storage from 'src/services/storage.service';
import { Track } from 'src/utils/types.utils';
import { MapPageService } from '../map-page.service';
import { laps, placed, track } from '../map.testing';
import LapsPanelComponent from './laps-panel.component';

/** The Laps tab's body on a map page showing `tracks`, `id` selected, on run 1 with `laps` timed on track 7 */
const setup = async (tracks: Track[], id: number | null = 7) => {
  vi.spyOn(window, 'fetch').mockImplementation(() => new Promise(() => undefined));
  TestBed.configureTestingModule({ providers: [MapPageService] });
  const storage = TestBed.inject(Storage);
  storage.setCurrentRunId(1);
  storage.setTracks(tracks);
  storage.setLiveLaps({ runId: 1, laps: { 7: laps }, live: {} });
  TestBed.inject(MapPageService).selectedTrackId.set(id);
  const fixture = TestBed.createComponent(LapsPanelComponent);
  fixture.autoDetectChanges();
  await fixture.whenStable();
  return { fixture };
};

describe('LapsPanelComponent', () => {
  it.each([
    ['no track is selected', [placed], null, 'Select or create a track.'],
    ['the track has no start line', [track(7)], 7, 'Place the start line to time laps.']
  ])('says what to do when %s', async (_, tracks, id, line) => {
    const { fixture } = await setup(tracks, id);

    expect(fixture.nativeElement.textContent.trim()).toBe(line);
  });

  it('lets the keyboard scroll the laps', async () => {
    const { fixture } = await setup([placed]);
    const body = fixture.nativeElement.querySelector('map-laps-table').parentElement as HTMLElement;

    expect(body.tabIndex).toBe(0);
  });
});
