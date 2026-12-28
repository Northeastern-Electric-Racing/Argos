import { MenuHarness } from '@angular/aria/menu/testing';
import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed';
import { TestBed } from '@angular/core/testing';
import { lap2, setup as mapPage } from '../color-by.testing';
import { MapPageService } from '../map-page.service';
import ViewOptionsComponent from './view-options.component';

describe('ViewOptionsComponent', () => {
  // With the laps whose start times are `ticked` ticked
  const setup = async (ticked: number[] = []) => {
    await mapPage({ ticked });
    const fixture = TestBed.createComponent(ViewOptionsComponent);
    document.body.appendChild(fixture.nativeElement);
    fixture.autoDetectChanges();
    await fixture.whenStable();
    const trigger = fixture.nativeElement.querySelector('button') as HTMLButtonElement;
    const items = async () => {
      trigger.click();
      await fixture.whenStable();
      return (await TestbedHarnessEnvironment.documentRootLoader(fixture).getHarness(MenuHarness)).getItems();
    };
    return { fixture, trigger, items, page: TestBed.inject(MapPageService) };
  };

  afterEach(() => {
    document.querySelectorAll('.cdk-overlay-container').forEach((c) => (c.innerHTML = ''));
  });

  it("is an icon button named View options, with the browser's tooltip, that opens a menu", async () => {
    const { trigger } = await setup();

    expect(trigger.getAttribute('aria-label')).toBe('View options');
    expect(trigger.title).toBe('View options');
    expect(['true', 'menu']).toContain(trigger.getAttribute('aria-haspopup'));
  });

  it('holds Fault pins as a checked menu checkbox, as the map starts with its fault pins shown', async () => {
    const { items } = await setup();
    const [faultPins] = await items();
    const host = await faultPins.host();

    expect(await faultPins.getText()).toBe('Fault pins');
    expect(await host.getAttribute('role')).toBe('menuitemcheckbox');
    expect(await host.getAttribute('aria-checked')).toBe('true');
  });

  it('hides the fault pins when Fault pins is chosen, and shows them again when it is chosen again', async () => {
    const { items, page } = await setup();
    await (await items())[0].click();

    expect(page.faultPins()).toBe(false);
    const [faultPins] = await items();
    expect(await (await faultPins.host()).getAttribute('aria-checked')).toBe('false');

    await faultPins.click();
    expect(page.faultPins()).toBe(true);
  });

  it('holds Color by over Fault pins while a lap is ticked: Off, Speed and HV power, Speed chosen to start', async () => {
    const { items } = await setup([lap2.startMs]);
    const all = await items();
    const label = document.getElementById('map-color-by');

    // The chosen item's text ends in its check icon's ligature, which is hidden from assistive tech
    expect(await Promise.all(all.map((item) => item.getText()))).toEqual(['Off', 'Speed check', 'HV power', 'Fault pins']);
    expect(label?.textContent).toBe('Color by');
    expect(label?.parentElement?.getAttribute('role')).toBe('group');
    const hosts = await Promise.all(all.slice(0, 3).map((item) => item.host()));
    expect(await Promise.all(hosts.map((host) => host.getAttribute('role')))).toEqual(Array(3).fill('menuitemradio'));
    expect(await Promise.all(hosts.map((host) => host.getAttribute('aria-checked')))).toEqual(['false', 'true', 'false']);
  });

  it('colors the line by the choice chosen, and leaves the fault pins be', async () => {
    const { items, page } = await setup([lap2.startMs]);
    await (await items())[2].click();

    expect(page.colorBy()).toBe('hv');
    expect(page.faultPins()).toBe(true);
    const [off, speed, hv] = await items();
    expect(await (await hv.host()).getAttribute('aria-checked')).toBe('true');
    expect(await (await speed.host()).getAttribute('aria-checked')).toBe('false');

    await off.click();
    expect(page.colorBy()).toBe('off');
  });

  it('hides Color by while no lap is ticked, as there is no line to color', async () => {
    const { items } = await setup();

    expect(await Promise.all((await items()).map((item) => item.getText()))).toEqual(['Fault pins']);
    expect(document.getElementById('map-color-by')).toBeNull();
  });
});
