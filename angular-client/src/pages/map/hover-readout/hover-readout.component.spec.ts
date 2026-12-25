import { TestBed } from '@angular/core/testing';
import { Map as MapLibreMap, Marker } from 'maplibre-gl';
import { LINES } from 'src/utils/map.utils';
import { Fix, TimedLap } from 'src/utils/types.utils';
import { lap1, lap2, live, profile, setup } from '../color-by.testing';
import { tick } from '../map.testing';
import HoverReadoutComponent from './hover-readout.component';

// Lap 1 with its pack's temperature along it
const warm: TimedLap = { ...lap1, profile: { ...lap1.profile, packTempC: [30, 30.5, 31, 31.5, 32] } };

/**
 * The readout over a map page set up as `setup` has it, on a map 600 px tall and `mapPx` wide whose point for a fix is
 * `at(fix)` (the car `second`s into the run is 100 px right of the left edge and 50 px lower each second, from 300, 100
 * by default).
 * MapLibre's markers go into `container`, standing in for the map's canvas container, as a real map needs WebGL.
 */
const shown = async (
  options: Parameters<typeof setup>[0],
  at = (fix: Fix) => ({ x: 300, y: 100 + fix.timeMs / 20 }),
  mapPx = 1000
) => {
  const page = await setup({ runLaps: [warm, lap2], ...options });
  const container = document.body.appendChild(document.createElement('div'));
  vi.spyOn(Marker.prototype, 'addTo').mockImplementation(function (this: Marker) {
    container.appendChild(this.getElement());
    return this;
  });
  page.map.set({ project: at, getContainer: () => ({ clientWidth: mapPx, clientHeight: 600 }) } as unknown as MapLibreMap);
  const fixture = TestBed.createComponent(HoverReadoutComponent);
  document.body.appendChild(fixture.nativeElement);
  await fixture.whenStable();
  /** The cursor on the `line`th ticked lap's line, `second`s into the run */
  const hover = async (line: number, second: number) => {
    const fix = page.tickedLines()[line].find(({ timeMs }) => timeMs === second * 1000) ?? null;
    page.cursor.set({ point: { lat: 0, lon: 0 }, fix });
    await fixture.whenStable();
  };
  const panel = () => container.querySelector<HTMLElement>(':scope > div > div');
  return {
    page,
    fixture,
    container,
    hover,
    panel,
    // Each row's or line's words, as they read
    text: () =>
      [...(panel()?.querySelectorAll('p, dt, dd, th, td') ?? [])]
        .map((cell) => cell.textContent?.replace(/\s+/g, ' ').trim())
        .join(' | ') || null,
    // The rows' bold words, not the distance's over them
    bold: () => [...(panel()?.querySelectorAll('[data-bold]') ?? [])].map((cell) => cell.textContent?.trim())
  };
};

describe('HoverReadoutComponent', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it("shows a ticked lap's Speed, HV power and Pack temp where its line is hovered, under the distance, Color by's in bold", async () => {
    const { hover, text, bold } = await shown({ ticked: [lap1.startMs] });
    await hover(0, 2);

    expect(text()).toBe('0.02 km | Speed | 50 km/h | HV power | 10 kW | Pack temp | 31.0 °C');
    expect(bold()).toEqual(['Speed', '50 km/h']);
  });

  it('is hidden on a lap without a profile', async () => {
    const { hover, text } = await shown({ ticked: [lap1.startMs], runLaps: [{ ...lap1, profile: profile([]) }] });
    await hover(0, 2);

    expect(text()).toBeNull();
  });

  it("is hidden past the newest fix scylla has measured the live lap to, as it can't say what the car did there", async () => {
    const { hover, text } = await shown({ ticked: [live.startMs], seconds: [8, 9, 10, 11] });
    await hover(0, 10);

    expect(text()).toContain('Speed | 30 km/h');

    await hover(0, 11);

    expect(text()).toBeNull();
  });

  it('bolds HV power while Color by is HV power, and none while it is Off; Pack temp never', async () => {
    const { page, fixture, hover, bold } = await shown({ ticked: [lap1.startMs], colorBy: 'hv' });
    await hover(0, 3);

    expect(bold()).toEqual(['HV power', '20 kW']);

    page.colorBy.set('off');
    await fixture.whenStable();

    expect(bold()).toEqual([]);
  });

  it('leaves what Color by shows plain where it has no value', async () => {
    const gap = { ...warm, profile: { ...warm.profile, speedKmh: [0, 25, null, 75, 100] } };
    const { hover, text, bold } = await shown({ ticked: [lap1.startMs], runLaps: [gap, lap2] });
    await hover(0, 2);

    expect(text()).toContain('Speed | —');
    expect(bold()).toEqual([]);
  });

  it('marks the hovered point on the map, and goes when the cursor leaves the line', async () => {
    const { page, fixture, hover, container } = await shown({ ticked: [lap1.startMs] });
    await hover(0, 2);

    expect(container.children).toHaveLength(1);

    page.cursor.set({ point: { lat: 0, lon: 0 }, fix: null });
    await fixture.whenStable();

    expect(container.children).toHaveLength(0);
  });

  it('shows both laps at the same distance while comparing, and the focus less the ghost, either line hovered', async () => {
    const { hover, text, bold } = await shown({ ticked: [lap1.startMs, lap2.startMs] });
    // Lap 2, the focus, at 50 km/h all the way; lap 1 at 75 km/h 30 m in
    await hover(1, 3);

    expect(text()).toBe(
      '0.03 km | Lap 2 | Lap 1 | Δ 2 − 1 | Speed | 50 km/h | 75 km/h | -25 km/h | HV power | 5 kW | 20 kW | -15 kW | Pack temp | — | 31.5 °C | —'
    );
    expect(bold()).toEqual(['Speed', '50 km/h', '75 km/h', '-25 km/h']);

    await hover(0, 5);

    expect(text()).toContain('0.01 km');
    expect(text()).toContain('Speed | 50 km/h | 25 km/h | +25 km/h');
  });

  it('names the live lap as live while comparing it, and reads only the hovered lap once it is untimed, as Compare does', async () => {
    const untimed = { ...live, untimed: true };
    const { hover, text, panel, bold } = await shown({ ticked: [lap1.startMs, live.startMs], liveLapNow: untimed });
    await hover(0, 9);

    expect(panel()?.querySelector('thead')?.textContent?.replace(/\s+/g, ' ')).toContain('Lap 3 (live)');
    expect(text()).toContain('Speed | 40 km/h | — | —');
    expect(bold()).toEqual([]);

    await hover(1, 1);

    expect(text()).toContain('Speed | — | 25 km/h | —');
  });

  it("shows nothing with no lap ticked, as the cursor is then on the trace, nor while placing a line, in the right-click menu or a fault pin's popover", async () => {
    const { page, fixture, hover, panel } = await shown({ ticked: [] });
    page.cursor.set({ point: { lat: 0, lon: 0 }, fix: { lat: 42, lon: -84, timeMs: 2000 } });
    await fixture.whenStable();

    expect(panel()).toBeNull();

    tick(page, [lap1.startMs]);
    page.placing.set(LINES[0]);
    await hover(0, 2);

    expect(panel()).toBeNull();

    page.placing.set(null);
    page.contextMenu.set({ point: { lat: 42, lon: -84 }, x: 0, y: 0 });
    await hover(0, 2);

    expect(panel()).toBeNull();

    page.contextMenu.set(null);
    page.openPin.set('BMS/Critical/Cell_open_wire@1500');
    await hover(0, 2);

    expect(panel()).toBeNull();

    page.openPin.set(null);
    await hover(0, 2);

    expect(panel()).not.toBeNull();
  });

  it("sits left of the point, right of it near the map's left edge, and inside the map's top and bottom", async () => {
    const { hover, panel } = await shown({ ticked: [lap1.startMs] }, (fix) => ({ x: fix.timeMs / 10, y: fix.timeMs / 6 }));
    // jsdom lays nothing out, so the panel measures 0 × 0 and the point 0 across
    await hover(0, 1);

    expect(panel()?.style.left).toBe('-8px');
    expect(panel()?.style.top).toBe('0px');

    await hover(0, 0);

    expect(panel()?.style.left).toBe('8px');
    expect(panel()?.style.top).toBe('8px');

    await hover(0, 4);

    expect(parseFloat(panel()?.style.top ?? '')).toBeCloseTo(558 - 4000 / 6);
  });

  it("goes below the point where it fits on neither side of it, inside the map's right edge, or above it at the map's foot", async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(290);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(100);
    const at = (fix: Fix) => ({ x: 200, y: fix.timeMs === 4000 ? 550 : 300 });
    const { hover, panel } = await shown({ ticked: [lap1.startMs] }, at, 400);
    await hover(0, 2);

    expect(panel()?.style.left).toBe(`${400 - 8 - 290 - 200}px`);
    expect(panel()?.style.top).toBe('8px');

    await hover(0, 4);

    expect(panel()?.style.top).toBe('-108px');
  });

  it('goes below the map key where it would be under it', async () => {
    const key = document.body.appendChild(document.createElement('map-key'));
    // 354 px across from the map's left edge, 90 px down from its top
    const size = { offsetLeft: 10, offsetWidth: 344, offsetTop: 10, offsetHeight: 80 };
    Object.entries(size).forEach(([side, value]) => Object.defineProperty(key, side, { value }));
    const { hover, panel } = await shown({ ticked: [lap1.startMs] }, (fix) => ({ x: fix.timeMs / 10, y: 50 }));
    await hover(0, 3);

    expect(panel()?.style.top).toBe(`${98 - 50}px`);

    await hover(0, 4);

    expect(panel()?.style.top).toBe('0px');
  });
});
