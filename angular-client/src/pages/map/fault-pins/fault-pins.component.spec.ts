import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { Map as MapLibreMap, Marker } from 'maplibre-gl';
import { FaultService } from 'src/services/fault.service';
import Storage from 'src/services/storage.service';
import { LINES } from 'src/utils/map.utils';
import { FaultData } from 'src/utils/types.utils';
import { MapPageService } from '../map-page.service';
import { UiPopoverComponent } from 'src/ui/popover/popover.component';
import { fault, lap, liveLap, pending, placed, tick } from '../map.testing';
import FaultPinsComponent from './fault-pins.component';

@Component({ template: '' })
class Blank {}

/**
 * The pins over a map page with a run, its faults on the car's way north (map.testing's `fault`); MapLibre's markers go into
 * `container`, standing in for the map's canvas container (a real map needs WebGL), which `mapClick` listens on as
 * MapLibre does for its own clicks. The map shows all of the way until `inView` says otherwise; `move` moves it.
 */
const setup = () => {
  vi.spyOn(window, 'fetch').mockImplementation(() => pending);
  TestBed.configureTestingModule({
    providers: [MapPageService, provideRouter([{ path: 'faults/fault-graph', component: Blank }])]
  });
  const page = TestBed.inject(MapPageService);
  const storage = TestBed.inject(Storage);
  const faults = TestBed.inject(FaultService);
  const container = document.body.appendChild(document.createElement('div'));
  const mapCanvas = container.appendChild(document.createElement('canvas'));
  mapCanvas.tabIndex = 0;
  const mapClick = vi.fn();
  container.addEventListener('click', mapClick);
  const markers: Marker[] = [];
  vi.spyOn(Marker.prototype, 'addTo').mockImplementation(function (this: Marker) {
    markers.push(this);
    container.appendChild(this.getElement());
    return this;
  });
  const fixture = TestBed.createComponent(FaultPinsComponent);
  document.body.appendChild(fixture.nativeElement);
  const inView = vi.fn(() => true);
  const moveListeners = new Set<() => void>();
  const map = {
    getBounds: () => ({ contains: inView }),
    project: () => ({ x: 300, y: 300 }),
    fitBounds: () => undefined,
    getCanvas: () => mapCanvas,
    panTo: vi.fn(),
    on: (_: 'move', listener: () => void) => moveListeners.add(listener),
    off: (_: 'move', listener: () => void) => moveListeners.delete(listener)
  };
  const move = () => moveListeners.forEach((listener) => listener());
  page.map.set(map as unknown as MapLibreMap);
  storage.setCurrentRunId(1);
  TestBed.tick();
  const send = (...sent: FaultData[]) => {
    faults.addFault(sent);
    TestBed.tick();
  };
  const pins = () => [...container.querySelectorAll('button')];
  return { fixture, page, storage, faults, map, mapCanvas, inView, move, mapClick, markers, send, pins };
};

afterEach(() => {
  document.body.innerHTML = '';
});

describe('FaultPinsComponent pins', () => {
  it('pins each fault where scylla says the car was when it began', () => {
    const { markers, send } = setup();
    send(fault('Critical/Cell_open_wire', 1500));

    expect(markers.length).toBe(1);
    expect(markers[0].getLngLat().lng).toBe(-84);
    expect(markers[0].getLngLat().lat).toBeCloseTo(42.00005, 9);
  });

  it('pins no fault from before the run', () => {
    const { pins, send } = setup();
    send(fault('Critical/Pack_too_hot', 500, { place: null }));

    expect(pins()).toEqual([]);
  });

  // It began after the newest fix, so scylla first sends it there
  it('moves a pin once scylla has a fix that says where the car was', () => {
    const { markers, send } = setup();
    send(fault('Critical/Cell_open_wire', 3500, { place: { lat: 42.0002, lon: -84, gps: false } }));

    expect(markers.map((marker) => marker.getLngLat().lat)).toEqual([42.0002]);

    send(fault('Critical/Cell_open_wire', 3500));

    expect(markers.length).toBe(1);
    expect(markers[0].getLngLat().lat).toBeCloseTo(42.00025, 9);
  });

  // A "!" in danger orange or a triangle in warn amber, so the glyph tells them apart without color
  it('draws a Non-Critical fault as a warning and any other fault as critical, named as the Faults page names it', () => {
    const { pins, send } = setup();
    send(fault('Non-Critical/HV_Plate_Comms_Fault', 1500), fault('Overvoltage', 2500, { node: 'Dti' }));

    expect(pins().map((pin) => [pin.getAttribute('aria-label'), pin.textContent])).toEqual([
      ['Non-critical fault: Non-Critical/HV_Plate_Comms_Fault', 'warning'],
      ['Critical fault: Overvoltage', 'error']
    ]);
  });

  it('keeps its pins as they are when scylla resends the faults', () => {
    const { pins, send } = setup();
    send(fault('Critical/Cell_open_wire', 1500));
    const [pin] = pins();
    send(fault('Critical/Cell_open_wire', 1500));

    expect(pins()).toEqual([pin]);
  });

  it("takes the pins off the map while View options' Fault pins is off", () => {
    const { page, pins, send } = setup();
    send(fault('Critical/Cell_open_wire', 1500), fault('Critical/Cell_Voltage_Low', 2500));
    page.faultPins.set(false);
    TestBed.tick();

    expect(pins()).toEqual([]);

    page.faultPins.set(true);
    TestBed.tick();
    expect(pins().length).toBe(2);
  });

  it('takes a pin off the map once its fault leaves the faults scylla keeps', () => {
    const { pins, send } = setup();
    send(fault('Critical/Cell_open_wire', 1500), fault('Critical/Cell_Voltage_Low', 2500));
    send(fault('Critical/Cell_Voltage_Low', 2500));

    expect(pins().map((pin) => pin.getAttribute('aria-label'))).toEqual(['Critical fault: Critical/Cell_Voltage_Low']);
  });

  // The newest pin is on top, and Tab walks the run from its first fault
  it('stacks the pins in the order their faults began, whatever order scylla sends them in', () => {
    const { pins, send } = setup();
    const [early, late] = [fault('Critical/Cell_open_wire', 1500), fault('Critical/Pack_too_hot', 2500)];
    send(late, early);
    const [first, last] = pins();
    send(late, fault('Critical/Cell_Voltage_Low', 2000), early);

    expect(pins().map((pin) => pin.getAttribute('aria-label'))).toEqual([
      'Critical fault: Critical/Cell_open_wire',
      'Critical fault: Critical/Cell_Voltage_Low',
      'Critical fault: Critical/Pack_too_hot'
    ]);
    expect(pins()[0]).toBe(first);
    expect(pins()[2]).toBe(last);
  });

  // The BMS sends all its faults in one message, with one time, so in one spot
  it('puts a critical fault over a non-critical one that began at the same moment', () => {
    const { pins, send } = setup();
    send(fault('Critical/Cell_open_wire', 1500), fault('Non-Critical/Low_SoC', 1500));

    expect(pins().at(-1)?.getAttribute('aria-label')).toBe('Critical fault: Critical/Cell_open_wire');
  });

  // Laps stack their pins at the corner where a fault recurs, the newest on top
  it("raises the ticked laps' pins over the others, the live lap's too", () => {
    const { page, storage, pins, send } = setup();
    storage.setTracks([placed]);
    page.selectedTrackId.set(7);
    storage.setLiveLaps({ runId: 1, laps: { 7: [lap(1200, 2200)] }, live: { 7: liveLap(2200, 3000) } });
    send(fault('Critical/Cell_open_wire', 1500), fault('Critical/Pack_too_hot', 2500));
    const raised = () => {
      TestBed.tick();
      return pins().map((pin) => pin.hasAttribute('data-ticked'));
    };
    tick(page, [1200]);

    expect(raised()).toEqual([true, false]);

    tick(page, [2200]);

    expect(raised()).toEqual([false, true]);

    tick(page, []);

    expect(raised()).toEqual([false, false]);
  });

  it('gives the map focus when the focused pin leaves it, as when its fault leaves the faults scylla keeps', async () => {
    const { fixture, mapCanvas, pins, send } = setup();
    send(fault('Critical/Cell_open_wire', 1500), fault('Critical/Cell_Voltage_Low', 2500));
    pins()[0].focus();
    send(fault('Critical/Cell_Voltage_Low', 2500));
    await fixture.whenStable();

    expect(document.activeElement).toBe(mapCanvas);
  });

  it('takes the pins out of reach while a timing line is being placed, so a click there places its end', () => {
    const { page, pins, send } = setup();
    send(fault('Critical/Cell_open_wire', 1500));
    page.placing.set(LINES[0]);
    TestBed.tick();
    send(fault('Critical/Cell_open_wire', 1500), fault('Critical/Cell_Voltage_Low', 2500));

    expect(pins().map((pin) => pin.inert)).toEqual([true, true]);

    page.placing.set(null);
    TestBed.tick();
    expect(pins().map((pin) => pin.inert)).toEqual([false, false]);
  });

  // Tab reaches every pin, also one outside the map's view, and focus mustn't be out of sight (WCAG's Focus Not
  // Obscured)
  it('pans the map to a pin that takes focus outside its view, and leaves the map be for one in view', () => {
    const { pins, send, inView, map } = setup();
    inView.mockReturnValue(false);
    send(fault('Critical/Cell_open_wire', 1500));
    pins()[0].focus();

    expect(map.panTo).toHaveBeenCalledTimes(1);
    expect(map.panTo.mock.calls[0][0].lat).toBeCloseTo(42.00005, 9);

    pins()[0].blur();
    inView.mockReturnValue(true);
    pins()[0].focus();
    expect(map.panTo).toHaveBeenCalledTimes(1);
  });

  it("keeps a click on a pin from reaching the map, so it doesn't place a timing line", () => {
    const { mapClick, pins, send } = setup();
    send(fault('Critical/Cell_open_wire', 1500));
    pins()[0].click();

    expect(mapClick).not.toHaveBeenCalled();
  });
});

describe('FaultPinsComponent popover', () => {
  const completed = [lap(1200, 2200), lap(2200, 3000)];

  /** The pins over laps 1 and 2 of the selected track, from 1.2 s to 2.2 s and on to 3 s */
  const lapped = () => {
    const view = setup();
    view.storage.setTracks([placed]);
    view.page.selectedTrackId.set(7);
    view.storage.setLiveLaps({ runId: 1, laps: { 7: completed }, live: {} });
    const click = async (pin: HTMLButtonElement) => {
      pin.click();
      await view.fixture.whenStable();
    };
    return { ...view, click };
  };

  const popover = () => document.querySelector<HTMLElement>('[role="dialog"]');
  /** What the open popover says: its name, its lines, its rows (label and value) and its buttons */
  const shown = () => {
    const dialog = popover();
    return (
      dialog && {
        label: dialog.getAttribute('aria-label'),
        lines: [...dialog.querySelectorAll('p, h2')].map((line) => line.textContent?.trim()),
        rows: [...dialog.querySelectorAll('dt')].map((dt) => `${dt.textContent} ${dt.nextElementSibling?.textContent}`),
        buttons: [...dialog.querySelectorAll('button')].map(
          (button) => button.getAttribute('aria-label') ?? button.textContent?.trim()
        )
      }
    );
  };

  it("opens a pin's fault: its name, where it came from, when, and in which lap", async () => {
    const { click, pins, send } = lapped();
    send(fault('Critical/Cell_open_wire', 2500));
    await click(pins()[0]);

    expect(shown()).toEqual({
      label: 'Fault on track',
      lines: ['Fault on track', 'Critical/Cell_open_wire', 'Bms · Critical · active 2.1 s, then cleared'],
      rows: ['Time 19:00:02.5', 'Lap 2 · 00:00.80 · 0.3 s in'],
      buttons: ['Close', 'Open in Faults']
    });
  });

  it('gives a fault still active its time so far, and a fault in the lap being driven that lap with no lap time', async () => {
    const { click, storage, pins, send } = lapped();
    storage.setLiveLaps({ runId: 1, laps: { 7: completed }, live: { 7: liveLap(3000, 4000) } });
    send(fault('Non-Critical/HV_Plate_Comms_Fault', 3500, { lastSeen: new Date(7500), expired: false }));
    await click(pins()[0]);

    expect(shown()?.lines.at(-1)).toBe('Bms · Non-critical · active 4.0 s');
    expect(shown()?.rows).toEqual(['Time 19:00:03.5', 'Lap 3 · 0.5 s in']);
  });

  it('says a fault began in a lap that lost GPS, which has no time', async () => {
    const { click, storage, pins, send } = lapped();
    const laps = completed.map((lap) => ({ ...lap, untimed: true }));
    storage.setLiveLaps({ runId: 1, laps: { 7: laps }, live: {} });
    send(fault('Critical/Cell_open_wire', 2500));
    await click(pins()[0]);

    expect(shown()?.rows[1]).toBe('Lap 2 · GPS lost · 0.3 s in');
  });

  it('lists the other faults that began at the same moment, as their pins are under this one', async () => {
    const { click, pins, send } = lapped();
    send(
      fault('Critical/Cell_open_wire', 1500),
      fault('Non-Critical/Low_SoC', 1500),
      fault('Critical/Pack_too_hot', 1500),
      fault('Critical/Cell_Voltage_Low', 1600)
    );
    await click(pins()[1]);

    expect(shown()?.lines).toContain('Critical/Cell_open_wire');
    expect([...(popover()?.querySelectorAll('dd > div') ?? [])].map((other) => other.textContent)).toEqual([
      'Non-Critical/Low_SoC',
      'Critical/Pack_too_hot'
    ]);
  });

  it("says a fault from a GPS dropout is pinned at the car's last known position", async () => {
    const { click, pins, send } = lapped();
    const lastSeen = { lat: 42.0002, lon: -84, gps: false };
    send(fault('Critical/Cell_open_wire', 2500), fault('Critical/Pack_too_hot', 8000, { place: lastSeen }));
    await click(pins()[0]);
    expect(shown()?.lines).not.toContain('No GPS: last known position');

    await click(pins()[1]);
    expect(shown()?.lines).toContain('No GPS: last known position');
  });

  it('leaves out how long a fault seen once was active', async () => {
    const { click, pins, send } = lapped();
    send(
      fault('Critical/Cell_open_wire', 1500, { lastSeen: new Date(1500) }),
      fault('Critical/Pack_too_hot', 2500, { lastSeen: new Date(2500), expired: false })
    );
    await click(pins()[0]);
    expect(shown()?.lines.at(-1)).toBe('Bms · Critical · cleared');

    await click(pins()[1]);
    expect(shown()?.lines.at(-1)).toBe('Bms · Critical · active');
  });

  it('leaves out the Lap row for a fault in no lap, as on the way to the first start crossing', async () => {
    const { click, pins, send } = lapped();
    send(fault('Critical/Cell_open_wire', 1100));
    await click(pins()[0]);

    expect(shown()?.rows).toEqual(['Time 19:00:01.1']);
  });

  it("shows one popover at a time, its pin's, and marks that pin", async () => {
    const { click, pins, send } = lapped();
    send(fault('Critical/Cell_open_wire', 1500), fault('Critical/Cell_Voltage_Low', 2500));
    const [first, second] = pins();
    await click(first);
    await click(second);

    expect(document.querySelectorAll('[role="dialog"]').length).toBe(1);
    expect(shown()?.lines[1]).toBe('Critical/Cell_Voltage_Low');
    expect([first, second].map((pin) => pin.getAttribute('aria-expanded'))).toEqual(['false', 'true']);

    await click(second);
    expect(popover()).toBeNull();
    expect(second.getAttribute('aria-expanded')).toBe('false');
  });

  it("tells the page which pin's popover is open, for the hover readout to give way to, and none once it closes", async () => {
    const { click, page, pins, send } = lapped();
    send(fault('Critical/Cell_open_wire', 1500));
    await click(pins()[0]);

    expect(page.openPin()).toContain('Critical/Cell_open_wire');

    await click(pins()[0]);

    expect(page.openPin()).toBeNull();
  });

  it.each([
    [
      'Escape',
      () =>
        document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }))
    ],
    ['its ×', () => popover()?.querySelector<HTMLButtonElement>('button[aria-label="Close"]')?.click()]
  ])('closes on %s, giving focus back to the pin', async (_, close) => {
    const { click, fixture, pins, send } = lapped();
    send(fault('Critical/Cell_open_wire', 2500));
    await click(pins()[0]);
    expect(popover()?.contains(document.activeElement)).toBe(true);

    close();
    await fixture.whenStable();
    expect(popover()).toBeNull();
    expect(document.activeElement).toBe(pins()[0]);
  });

  // Left where it was, it would stand beside another pin
  it("follows its pin as the map moves, and closes once the pin leaves the map's view, giving the map focus", async () => {
    const { click, fixture, inView, map, mapCanvas, move, pins, send } = lapped();
    send(fault('Critical/Cell_open_wire', 2500));
    await click(pins()[0]);
    const reposition = vi.spyOn(UiPopoverComponent.prototype, 'reposition');
    move();

    expect(reposition).toHaveBeenCalledTimes(1);
    expect(popover()).not.toBeNull();

    inView.mockReturnValue(false);
    move();
    await fixture.whenStable();
    expect(popover()).toBeNull();
    expect(document.activeElement).toBe(mapCanvas);
    expect(map.panTo).not.toHaveBeenCalled();
  });

  it("closes once its pin's fault leaves the faults scylla keeps, giving the map focus", async () => {
    const { click, fixture, mapCanvas, pins, send } = lapped();
    send(fault('Critical/Cell_open_wire', 2500), fault('Critical/Cell_Voltage_Low', 2600));
    await click(pins()[0]);
    send(fault('Critical/Cell_Voltage_Low', 2600));
    await fixture.whenStable();

    expect(popover()).toBeNull();
    expect(document.activeElement).toBe(mapCanvas);
  });

  it('closes once its pin leaves the map, as when Fault pins is turned off', async () => {
    const { click, fixture, page, pins, send } = lapped();
    send(fault('Critical/Cell_open_wire', 2500));
    await click(pins()[0]);
    page.faultPins.set(false);
    await fixture.whenStable();

    expect(popover()).toBeNull();
  });

  it('opens the fault on the Faults page from Open in Faults, as a row there does', async () => {
    const { click, faults, fixture, pins, send } = lapped();
    const sent = fault('Critical/Cell_open_wire', 2500);
    send(sent);
    await click(pins()[0]);
    [...(popover()?.querySelectorAll('button') ?? [])]
      .find((button) => button.textContent?.includes('Open in Faults'))
      ?.click();
    await fixture.whenStable();

    expect(faults.getSelectedFault().value).toEqual(sent);
    expect(TestBed.inject(Router).url).toBe('/faults/fault-graph');
  });
});
