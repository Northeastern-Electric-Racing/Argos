import { TestBed } from '@angular/core/testing';
import { OPTIONAL_COLUMNS, OptionalColumn, SIDEBAR_PX, widthFor } from '../laps-columns';
import { MapPageService } from '../map-page.service';
import { showing } from '../map.testing';
import SidebarHandleComponent from './sidebar-handle.component';

/** The handle on a page `pageWidth` wide whose laps table shows `shown` */
const setup = (shown: readonly OptionalColumn[] = OPTIONAL_COLUMNS, pageWidth = 1600) => {
  vi.stubGlobal('innerWidth', pageWidth);
  TestBed.configureTestingModule({ providers: [MapPageService] });
  const page = TestBed.inject(MapPageService);
  page.columns.set(showing(...shown));
  const fixture = TestBed.createComponent(SidebarHandleComponent);
  fixture.autoDetectChanges();
  const handle = fixture.nativeElement as HTMLElement;
  // The test DOM has no pointer capture
  handle.setPointerCapture = () => undefined;
  const point = (type: string, clientX: number, button = 0) =>
    handle.dispatchEvent(new MouseEvent(type, { clientX, button }));
  const press = (key: string) => handle.dispatchEvent(new KeyboardEvent('keydown', { key }));
  return { page, fixture, handle, point, press };
};

describe('SidebarHandleComponent', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('widens the sidebar as it is dragged left, by as far as the pointer moves, until it is let go', () => {
    const { page, point } = setup();
    point('pointerdown', 1243);
    point('pointermove', 1143);

    expect(page.sidebarPx()).toBe(SIDEBAR_PX + 100);

    point('pointermove', 1193);
    point('lostpointercapture', 1193);
    point('pointermove', 1000);

    expect(page.sidebarPx()).toBe(SIDEBAR_PX + 50);
  });

  it('leaves the sidebar alone on a right-click', () => {
    const { page, point } = setup();
    point('pointerdown', 1243, 2);
    point('pointermove', 1143);

    expect(page.sidebarPx()).toBe(SIDEBAR_PX);
  });

  it("stops at the normal width and at the columns' width", () => {
    const { page, point } = setup();
    point('pointerdown', 1240);
    point('pointermove', 0);

    expect(page.sidebarPx()).toBe(widthFor(OPTIONAL_COLUMNS));
    expect(page.tableScrolls()).toBe(false);

    point('pointermove', 1600);

    expect(page.sidebarPx()).toBe(SIDEBAR_PX);
    expect(page.tableScrolls()).toBe(true);
  });

  it('leaves the map at least 360 px, also as the page gets narrower', () => {
    const { page, point } = setup(OPTIONAL_COLUMNS, 1000);
    point('pointerdown', 640);
    point('pointermove', 0);

    expect(page.sidebarPx()).toBe(640);

    vi.stubGlobal('innerWidth', 900);
    window.dispatchEvent(new Event('resize'));

    expect(page.sidebarPx()).toBe(540);
  });

  it('widens with the Left arrow, narrows with the Right, and says how wide the sidebar is', async () => {
    const { page, fixture, handle, press } = setup();
    press('ArrowLeft');
    press('ArrowLeft');
    press('ArrowRight');
    await fixture.whenStable();

    expect(page.sidebarPx()).toBe(SIDEBAR_PX + 20);
    expect(handle.getAttribute('aria-valuenow')).toBe(String(SIDEBAR_PX + 20));
    expect(handle.getAttribute('aria-valuemax')).toBe(String(widthFor(OPTIONAL_COLUMNS)));
  });

  it('fits every column on a double-click, and goes back to the normal width on the next', () => {
    const { page, point } = setup();
    point('dblclick', 1240);

    expect(page.sidebarPx()).toBe(widthFor(OPTIONAL_COLUMNS));

    // the pointer slips a little between the clicks
    point('pointerdown', 1000);
    point('pointermove', 1002);
    point('dblclick', 1002);

    expect(page.sidebarPx()).toBe(SIDEBAR_PX);
  });

  it('fits columns only a few px too wide on a double-click too', () => {
    const { page, point } = setup(['avgKw', 'maxPackTemp']);
    point('dblclick', 1240);

    expect(page.sidebarPx()).toBe(widthFor(['avgKw', 'maxPackTemp']));
    expect(page.tableScrolls()).toBe(false);
  });

  it('gives the map back what a column took once the column is taken out', () => {
    const { page, point } = setup();
    point('dblclick', 1240);
    page.columns.set(showing('energy', 'delta'));

    expect(page.sidebarPx()).toBe(SIDEBAR_PX);
  });
});
