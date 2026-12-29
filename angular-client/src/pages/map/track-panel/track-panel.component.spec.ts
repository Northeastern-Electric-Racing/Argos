import { TestBed } from '@angular/core/testing';
import Storage from 'src/services/storage.service';
import { ConfirmService } from 'src/ui/confirm/confirm.service';
import { Track } from 'src/utils/types.utils';
import { MapPageService } from '../map-page.service';
import { failed, json, pending, placed, settle, track } from '../map.testing';
import TrackPanelComponent from './track-panel.component';

/** The Track tab's body on a map page showing `tracks`, with `respond` answering its requests by URL */
const setup = async (tracks: Track[], respond: (url: string) => Promise<Response> = () => pending) => {
  const fetchSpy = vi.spyOn(window, 'fetch').mockImplementation((url) => respond(String(url)));
  TestBed.configureTestingModule({ providers: [MapPageService] });
  TestBed.inject(Storage).setTracks(tracks);
  const page = TestBed.inject(MapPageService);
  const fixture = TestBed.createComponent(TrackPanelComponent);
  // In the document, so focus can move and the menu's overlay has somewhere to open
  document.body.appendChild(fixture.nativeElement);
  fixture.autoDetectChanges();
  await fixture.whenStable();
  const calls = (path: RegExp) => fetchSpy.mock.calls.filter(([url]) => path.test(String(url)));
  const query = <T extends Element>(selector: string): T => fixture.nativeElement.querySelector(selector);
  /** Lets the page's pending promises, the render and the menu's focus moves run */
  const stable = async () => {
    await settle();
    await fixture.whenStable();
  };
  return { calls, fixture, page, query, stable };
};

const selected = async (tracks: Track[], respond?: (url: string) => Promise<Response>) => {
  const panel = await setup(tracks, respond);
  panel.page.selectedTrackId.set(7);
  await panel.fixture.whenStable();
  return panel;
};

type Panel = Awaited<ReturnType<typeof setup>>;

const trigger = (panel: Panel) => panel.query<HTMLButtonElement>('button[aria-haspopup]');
/** The trigger's accessible name, from the elements its aria-labelledby names */
const triggerName = (panel: Panel) =>
  trigger(panel)
    .getAttribute('aria-labelledby')
    ?.split(' ')
    .map((id) => document.getElementById(id)?.textContent?.trim())
    .join(' ');
const openMenu = async (panel: Panel) => {
  trigger(panel).click();
  await panel.stable();
};
// An item's label, without its check mark's ligature text
const label = (item: Element) => item.querySelector('span')?.textContent?.trim();
const menuItems = () => [...document.querySelectorAll('[role^="menuitem"]')];
const choose = async (panel: Panel, name: string) => {
  await openMenu(panel);
  (menuItems().find((item) => label(item) === name) as HTMLElement).click();
  await panel.stable();
};

afterEach(() => {
  document.querySelectorAll('map-track-panel').forEach((panel) => panel.remove());
  document.querySelectorAll('.cdk-overlay-container').forEach((container) => (container.innerHTML = ''));
});

describe('TrackPanelComponent timing lines', () => {
  const latitudeInput = (panel: Panel) => panel.query<HTMLInputElement>('input[aria-label="Start line end 1 latitude"]');

  it('heads the track and its timing lines', async () => {
    const { fixture } = await selected([placed]);
    const headings = [...fixture.nativeElement.querySelectorAll('h2')].map((h: HTMLElement) => h.textContent);

    expect(headings).toEqual(['Track', 'Timing lines']);
  });

  it('says what a start line alone times, until there is a finish line', async () => {
    const hint = async (shown: Track) => (await selected([shown])).fixture.nativeElement.textContent.includes('Start only');

    expect(await hint(placed)).toBe(true);
    TestBed.resetTestingModule();
    expect(await hint({ ...placed, finishLine: placed.startLine })).toBe(false);
  });

  it("names each line's buttons by its line", async () => {
    const { fixture } = await selected([placed]);
    const names = [...fixture.nativeElement.querySelectorAll('button[aria-label]')].map((button: HTMLElement) =>
      button.getAttribute('aria-label')
    );

    expect(names).toEqual(['Clear start line', 'Place finish line']);
  });

  it('offers no Place until a track is selected', async () => {
    const { fixture } = await setup([placed]);

    expect(fixture.nativeElement.textContent).toContain('Start line');
    expect(fixture.nativeElement.querySelectorAll('button[aria-label]').length).toBe(0);
  });

  it("labels each line end's coordinates behind Edit coordinates", async () => {
    const panel = await selected([placed]);
    const label = latitudeInput(panel).closest('label');

    expect(label?.closest('details')?.querySelector('summary')?.textContent).toContain('Edit coordinates');
    expect(label?.querySelector('span')?.textContent).toBe('End 1: latitude, longitude');
  });

  it('places a line from its Place button, and stops on a second press', async () => {
    const { page, query } = await selected([track(7)]);
    const place = query<HTMLButtonElement>('button[aria-label="Place start line"]');
    place.click();

    expect(page.placing()?.kind).toBe('start');

    place.click();
    expect(page.placing()).toBeNull();
  });

  it('saves a typed coordinate as that end of the line', async () => {
    const panel = await selected([placed]);
    const latitude = latitudeInput(panel);
    latitude.value = '42.0005';
    latitude.dispatchEvent(new Event('change'));

    expect(panel.calls(/\/tracks\//)).toEqual([
      [
        expect.stringMatching(/\/tracks\/edit\/7\/start$/),
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...placed.startLine, a: { lat: 42.0005, lon: -84 } })
        }
      ]
    ]);
  });

  it('puts back a typed coordinate that scylla rejects', async () => {
    const panel = await selected([placed], (url) => (url.includes('/tracks/edit/') ? Promise.resolve(failed) : pending));
    const latitude = latitudeInput(panel);
    latitude.value = '91';
    latitude.dispatchEvent(new Event('change'));
    await settle();

    expect(latitude.value).toBe('42.000000');
  });

  it('puts back an emptied coordinate without sending it', async () => {
    const panel = await selected([placed]);
    const latitude = latitudeInput(panel);
    latitude.value = '';
    latitude.dispatchEvent(new Event('change'));
    await settle();

    expect(latitude.value).toBe('42.000000');
    expect(panel.calls(/\/tracks\//)).toEqual([]);
  });

  // One button that turns from Clear to Place keeps focus as the line goes
  it("keeps focus on the line's button as Clear becomes Place", async () => {
    const { fixture, query, stable } = await selected([placed]);
    query<HTMLButtonElement>('button[aria-label="Clear start line"]').focus();
    TestBed.inject(Storage).setTracks([track(7)]);
    await fixture.whenStable();
    await stable();

    expect(document.activeElement).toBe(query('button[aria-label="Place start line"]'));
  });

  it('ignores a second write while one is saving', async () => {
    const { calls, query } = await selected([placed]);
    const clear = query<HTMLButtonElement>('button[aria-label="Clear start line"]');
    clear.click();
    clear.click();
    await settle();

    expect(calls(/\/tracks\/edit\//).length).toBe(1);
  });
});

describe('TrackPanelComponent track menu', () => {
  it('is named by its label and the selected track', async () => {
    const panel = await selected([track(7, 'Mock loop')]);

    expect(triggerName(panel)).toBe('Track Mock loop');
  });

  it('asks for a track while none is selected', async () => {
    const panel = await setup([track(7)]);

    expect(triggerName(panel)).toBe('Track Select a track');
  });

  it('lists the tracks, the selected one checked, then New track and Delete', async () => {
    const panel = await selected([track(7, 'Mock loop'), track(8, 'Gainesville')]);
    await openMenu(panel);

    expect(menuItems().map(label)).toEqual(['Mock loop', 'Gainesville', 'New track', 'Delete']);
    expect(menuItems().map((item) => item.getAttribute('aria-checked'))).toEqual(['true', 'false', null, null]);
  });

  it('titles each track with its name, which a long one truncates', async () => {
    const panel = await selected([track(7, 'Mock loop'), track(8, 'Gainesville')]);
    await openMenu(panel);

    expect(trigger(panel).querySelector('[title]')?.getAttribute('title')).toBe('Mock loop');
    expect(menuItems().map((item) => item.getAttribute('title'))).toEqual(['Mock loop', 'Gainesville', null, null]);
  });

  it('offers no Delete while no track is selected', async () => {
    const panel = await setup([track(7, 'Mock loop')]);
    await openMenu(panel);

    expect(menuItems().map(label)).toEqual(['Mock loop', 'New track']);
  });

  it('selects the track chosen from it', async () => {
    const panel = await selected([track(7, 'Mock loop'), track(8, 'Gainesville')]);
    await choose(panel, 'Gainesville');

    expect(panel.page.selectedTrackId()).toBe(8);
    expect(triggerName(panel)).toBe('Track Gainesville');
  });

  it('deletes the selected track once the dialog confirms it', async () => {
    const panel = await selected([track(7)]);
    vi.spyOn(TestBed.inject(ConfirmService), 'confirm').mockImplementation(({ accept }) => accept?.());
    await choose(panel, 'Delete');

    expect(panel.calls(/\/tracks\//)).toEqual([[expect.stringMatching(/\/tracks\/delete\/7$/), { method: 'POST' }]]);
  });
});

describe('TrackPanelComponent new track', () => {
  const nameInput = (panel: Panel) => panel.query<HTMLInputElement>('input[aria-label="New track name"]');
  const newTrackButton = (panel: Panel) =>
    [...panel.fixture.nativeElement.querySelectorAll('button')].find(
      (button: HTMLButtonElement) => button.textContent?.trim() === 'New track'
    ) as HTMLButtonElement;
  const type = (panel: Panel, name: string) => {
    nameInput(panel).value = name;
    nameInput(panel).dispatchEvent(new Event('input'));
  };
  const key = (panel: Panel, name: string) =>
    nameInput(panel).dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
  const naming = async (addResponse: Promise<Response> = pending) => {
    const panel = await setup([], (url) => (url.endsWith('/tracks/add') ? addResponse : pending));
    await choose(panel, 'New track');
    return panel;
  };

  it('opens a name field in place of the menu, with focus in it', async () => {
    const panel = await naming();

    expect(trigger(panel)).toBeNull();
    expect(document.activeElement).toBe(nameInput(panel));
    expect(newTrackButton(panel).disabled).toBe(true);
  });

  it("hides the selected track's timing lines until it's done, as nothing there says whose they are", async () => {
    const panel = await selected([placed]);
    await choose(panel, 'New track');

    expect(panel.fixture.nativeElement.textContent).not.toContain('Start line');

    key(panel, 'Escape');
    await panel.stable();

    expect(panel.fixture.nativeElement.textContent).toContain('Start line');
  });

  it('creates and selects the track on Enter, then gives focus back to the menu', async () => {
    const panel = await naming(Promise.resolve(json(track(9, 'Gainesville'))));
    type(panel, 'Gainesville');
    key(panel, 'Enter');
    await panel.stable();

    expect(panel.calls(/\/tracks\/add$/).length).toBe(1);
    expect(panel.page.selectedTrackId()).toBe(9);
    expect(nameInput(panel)).toBeNull();
    expect(document.activeElement).toBe(trigger(panel));
  });

  it('creates the track from its New track button', async () => {
    const panel = await naming(Promise.resolve(json(track(9, 'Gainesville'))));
    type(panel, 'Gainesville');
    await panel.fixture.whenStable();
    newTrackButton(panel).click();
    await panel.stable();

    expect(panel.page.selectedTrackId()).toBe(9);
  });

  it('keeps the field and its name when the create fails', async () => {
    const panel = await naming(Promise.resolve(failed));
    type(panel, 'Gainesville');
    key(panel, 'Enter');
    await panel.stable();

    expect(nameInput(panel).value).toBe('Gainesville');
    expect(panel.page.selectedTrackId()).toBeNull();
  });

  it('ignores Enter while a create is in flight', async () => {
    const panel = await naming();
    type(panel, 'Gainesville');
    key(panel, 'Enter');
    key(panel, 'Enter');
    await panel.stable();

    expect(panel.calls(/\/tracks\/add$/).length).toBe(1);
  });

  it.each([
    ['its field', nameInput],
    ['its New track button', newTrackButton]
  ])('closes on Escape from %s without creating, and gives focus back to the menu', async (_, target) => {
    const panel = await naming();
    type(panel, 'Gainesville');
    target(panel).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await panel.stable();

    expect(panel.calls(/\/tracks\/add$/).length).toBe(0);
    expect(nameInput(panel)).toBeNull();
    expect(document.activeElement).toBe(trigger(panel));
  });

  it.each([
    ['keeps the field and creates nothing', 'Gainesville', true],
    ['closes', '', false]
  ])('%s when focus leaves a field holding "%s"', async (_, name, open) => {
    const panel = await naming();
    type(panel, name);
    nameInput(panel).dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }));
    await panel.stable();

    expect(panel.calls(/\/tracks\/add$/).length).toBe(0);
    expect(!!nameInput(panel)).toBe(open);
  });

  it('stays open while focus moves to its New track button', async () => {
    const panel = await naming();
    type(panel, 'Gainesville');
    nameInput(panel).dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: newTrackButton(panel) }));
    await panel.stable();

    expect(panel.calls(/\/tracks\/add$/).length).toBe(0);
    expect(nameInput(panel)).not.toBeNull();
  });
});
