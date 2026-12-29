import { TestBed } from '@angular/core/testing';
import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed';
import { AccordionHarness } from '@angular/aria/accordion/testing';
import Storage from 'src/services/storage.service';
import { LINES } from 'src/utils/map.utils';
import { TimedLap, Track } from 'src/utils/types.utils';
import { MapPageService } from '../map-page.service';
import { OPTIONAL_COLUMNS } from '../laps-columns';
import { laps, placed, showing, track } from '../map.testing';
import LapsPanelComponent from './laps-panel.component';

/** The Laps tab's body on a map page showing `tracks`, `id` selected, on run 1 with `runLaps` timed on track 7 */
const setup = async (tracks: Track[], id: number | null = 7, runLaps: TimedLap[] = laps) => {
  vi.spyOn(window, 'fetch').mockImplementation(() => new Promise(() => undefined));
  TestBed.configureTestingModule({ providers: [MapPageService] });
  const storage = TestBed.inject(Storage);
  storage.setCurrentRunId(1);
  storage.setTracks(tracks);
  storage.setLiveLaps({ runId: 1, laps: { 7: runLaps }, live: {} });
  const page = TestBed.inject(MapPageService);
  page.selectedTrackId.set(id);
  const fixture = TestBed.createComponent(LapsPanelComponent);
  fixture.autoDetectChanges();
  await fixture.whenStable();
  const loader = TestbedHarnessEnvironment.loader(fixture);
  // A section's title is its header's text: the chevron's icon name, then the section's name
  const titles = async (filter: { expanded?: boolean } = {}) =>
    Promise.all(
      (await loader.getAllHarnesses(AccordionHarness.with(filter))).map(async (section) =>
        (await section.getTitle()).replace('chevron_right', '').trim()
      )
    );
  const expanded = () => titles({ expanded: true });
  const section = (name: string) => loader.getHarness(AccordionHarness.with({ title: new RegExp(`${name}\\s*$`) }));
  return { page, fixture, titles, expanded, section };
};

describe('LapsPanelComponent', () => {
  it('shows Compare, collapsed, then Laps, open, once the run has a completed lap', async () => {
    const { titles, expanded } = await setup([placed]);

    expect(await titles()).toEqual(['Compare', 'Laps']);
    expect(await expanded()).toEqual(['Laps']);
  });

  it.each([
    ['during the first lap', []],
    ['while the only completed lap lost GPS', [{ ...laps[0], untimed: true }]]
  ])('shows only Laps %s', async (_, runLaps) => {
    const { titles } = await setup([placed], 7, runLaps);

    expect(await titles()).toEqual(['Laps']);
  });

  it.each([
    ['no track is selected', [placed], null, 'Select or create a track.'],
    ['the track has no start line', [track(7)], 7, 'Place the start line to time laps.']
  ])('shows no sections, only what to do, when %s', async (_, tracks, id, line) => {
    const { fixture, titles } = await setup(tracks, id);

    expect(await titles()).toEqual([]);
    expect(fixture.nativeElement.textContent.trim()).toBe(line);
  });

  it('opens and closes Compare and Laps independently of each other', async () => {
    const { section, expanded } = await setup([placed]);
    await (await section('Compare')).expand();

    expect(await expanded()).toEqual(['Compare', 'Laps']);

    await (await section('Laps')).collapse();

    expect(await expanded()).toEqual(['Compare']);
  });

  it("holds Compare's rows in Compare and the laps table in Laps", async () => {
    const { fixture, section } = await setup([placed]);
    await (await section('Compare')).expand();
    const panels = [...fixture.nativeElement.querySelectorAll('[ngAccordionPanel]')] as HTMLElement[];

    expect(panels[0].querySelector('map-compare')).not.toBeNull();
    expect(panels[1].querySelector('map-laps-table')?.textContent).toContain('01:12.50');
  });

  it('lets the keyboard scroll the laps, down and sideways to the columns the Topics menu adds, at any width', async () => {
    const { fixture } = await setup([placed]);
    const body = fixture.nativeElement.querySelector('map-laps-table').closest('[uiAccordionBody]') as HTMLElement;

    expect(body.tabIndex).toBe(0);
  });

  it('marks the laps while their columns scroll sideways, to show the scrollbar and rule off the pinned columns', async () => {
    const { page, fixture } = await setup([placed]);
    const marked = () => fixture.nativeElement.querySelector('map-laps-table').closest('[data-scrolls]') !== null;

    expect(marked()).toBe(false);

    page.columns.set(showing(...OPTIONAL_COLUMNS));
    await fixture.whenStable();

    expect(marked()).toBe(true);
  });

  it('moves focus from the Compare header to the Laps header when Compare hides, as it does for a new run', async () => {
    const { fixture, section } = await setup([placed]);
    await (await section('Compare')).focus();
    TestBed.inject(Storage).setCurrentRunId(2);
    await fixture.whenStable();

    expect(document.activeElement).toBe(fixture.nativeElement.querySelector('[ngAccordionTrigger]'));
    expect(document.activeElement?.textContent).toContain('Laps');
  });

  // Placing from the map's right-click stays on this tab during a live run, so the laps table mustn't jump.
  it('keeps Compare as it is while a line is placed during a live run', async () => {
    const { page, fixture, section, titles, expanded } = await setup([placed]);
    await (await section('Compare')).expand();
    page.placeFrom(LINES[1], { lat: 42, lon: -84.001 });
    await fixture.whenStable();

    expect(await titles()).toEqual(['Compare', 'Laps']);
    expect(await expanded()).toEqual(['Compare', 'Laps']);
  });
});
