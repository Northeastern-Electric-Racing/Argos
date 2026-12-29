import { TestBed } from '@angular/core/testing';
import Storage from 'src/services/storage.service';
import { LINES } from 'src/utils/map.utils';
import { Track } from 'src/utils/types.utils';
import { MapPageService } from '../map-page.service';
import { placed, track } from '../map.testing';
import MapContextMenuComponent from './map-context-menu.component';

/** The right-click menu on a map page showing `tracks`, `id` selected, over a map that records its handlers */
const setup = async (tracks: Track[], id: number | null = 7) => {
  TestBed.configureTestingModule({ providers: [MapPageService] });
  TestBed.inject(Storage).setTracks(tracks);
  const page = TestBed.inject(MapPageService);
  page.selectedTrackId.set(id);
  const handlers = new Map<string, (event?: unknown) => void>();
  const container = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'map' }));
  const canvas = container.appendChild(Object.assign(document.createElement('canvas'), { tabIndex: 0 }));
  page.map.set({
    on: (type: string, handler: () => void) => handlers.set(type, handler),
    getCanvas: () => canvas,
    fitBounds: () => undefined,
    unproject: ({ x, y }: { x: number; y: number }) => ({ lng: x, lat: y })
  } as never);
  const fixture = TestBed.createComponent(MapContextMenuComponent);
  fixture.autoDetectChanges();
  await fixture.whenStable();
  /** Fires one of the map's events, and lets the page render what it changed */
  const fire = async (type: string, event?: unknown) => {
    handlers.get(type)?.(event);
    await fixture.whenStable();
  };
  const rightClick = (lat: number, lon: number) =>
    fire('contextmenu', {
      lngLat: { lat, lng: lon },
      originalEvent: new MouseEvent('contextmenu', { clientX: 460, clientY: 765 })
    });
  const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  return { page, fixture, container, canvas, fire, rightClick, items };
};

describe('MapContextMenuComponent', () => {
  afterEach(() => document.getElementById('map')?.remove());

  it('offers to place the start or the finish line where the map is right-clicked', async () => {
    const { rightClick, items } = await setup([placed]);
    await rightClick(42, -84);

    expect(items().map((item) => item.textContent?.trim())).toEqual(['Place start line here', 'Place finish line here']);
  });

  it("opens on a right click on a line's end too, which MapLibre takes for the start of a drag", async () => {
    const { page, fixture, container, items } = await setup([placed]);
    const end = container.appendChild(
      Object.assign(document.createElement('div'), { className: 'maplibregl-marker-draggable' })
    );
    const click = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: -84, clientY: 42 });
    end.dispatchEvent(click);
    await fixture.whenStable();
    items()[0].click();

    expect(click.defaultPrevented).toBe(true);
    expect(page.pendingEnd()).toEqual({ lat: 42, lon: -84 });
  });

  // The track's start line is placed already: placing it again replaces it. The next map click places the second end.
  it.each([
    ['finish', 1],
    ['start', 0]
  ])("places the %s line's first end where the map was right-clicked, staying on the Laps tab", async (kind, index) => {
    const { page, fixture, rightClick, items } = await setup([placed]);
    await rightClick(42.5, -84);
    items()[index].click();
    await fixture.whenStable();

    expect(items()).toEqual([]);
    expect(page.placing()?.kind).toBe(kind);
    expect(page.pendingEnd()).toEqual({ lat: 42.5, lon: -84 });
    expect(page.tab()).toBe('laps');
  });

  it.each([
    ['without a track', () => undefined, null],
    ['while a line is being placed', (page: MapPageService) => page.togglePlacing(LINES[1]), 7]
  ])('is not offered %s', async (_, before, id) => {
    const { page, rightClick, items } = await setup([placed], id);
    before(page);
    await rightClick(42, -84);

    expect(items()).toEqual([]);
  });

  it('takes focus to its first item, and on Escape closes and gives it back to the map', async () => {
    const { fixture, canvas, rightClick, items } = await setup([placed]);
    await rightClick(42, -84);

    expect(document.activeElement).toBe(items()[0]);

    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await fixture.whenStable();

    expect(items()).toEqual([]);
    expect(document.activeElement).toBe(canvas);
  });

  it('closes once focus leaves it, as Tab or a click elsewhere takes it', async () => {
    const { fixture, canvas, rightClick, items } = await setup([placed]);
    await rightClick(42, -84);
    canvas.focus();
    await fixture.whenStable();

    expect(items()).toEqual([]);
  });

  it('stays open as the finger of the long press that opened it lifts, and closes at the next touch on the map', async () => {
    const { fire, rightClick, items } = await setup([placed]);
    await fire('touchstart');
    await rightClick(42, -84);
    const lift = new TouchEvent('touchend', { cancelable: true });
    await fire('touchend', { originalEvent: lift });

    expect(lift.defaultPrevented).toBe(true);
    expect(items().length).toBe(2);

    await fire('touchstart');
    const tap = new TouchEvent('touchend', { cancelable: true });
    await fire('touchend', { originalEvent: tap });

    expect(items()).toEqual([]);
    expect(tap.defaultPrevented).toBe(false);
  });

  it('closes when the map moves, or the track is deleted, as its point no longer matches', async () => {
    const { fixture, fire, rightClick, items } = await setup([placed, track(8)]);
    await rightClick(42, -84);
    await fire('movestart');

    expect(items()).toEqual([]);

    await rightClick(42, -84);
    TestBed.inject(Storage).setTracks([track(8)]);
    await fixture.whenStable();

    expect(items()).toEqual([]);
  });
});
