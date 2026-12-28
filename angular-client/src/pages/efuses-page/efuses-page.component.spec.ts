import { TestBed } from '@angular/core/testing';
import Storage from 'src/services/storage.service';
import EfusesPageComponent from './efuses-page.component';

describe('EfusesPageComponent', () => {
  afterEach(() => vi.restoreAllMocks());

  // Keys and topics as defined in Odyssey-Definitions' can-messages/calypso_cmd.json.
  it.each([
    ['Dashboard', 'eFuse_Dashboard', 'CMD_STATE/eFuse_Dashboard/state'],
    ['Brake', 'eFuse_Brake', 'CMD_STATE/eFuse_Brake/state'],
    ['Shutdown', 'eFuse_Shutdown', 'CMD_STATE/eFuse_Shutdown/state'],
    ['LV', 'eFuse_LV', 'CMD_STATE/eFuse_LV/state'],
    ['Radfan', 'eFuse_Radfan', 'CMD_STATE/eFuse_Radfan/state'],
    ['Fanbatt', 'eFuse_Fanbatt', 'CMD_STATE/eFuse_Fanbatt/state'],
    ['Pump One', 'eFuse_PumpOne', 'CMD_STATE/eFuse_PumpOne/state'],
    ['Pump Two', 'eFuse_PumpTwo', 'CMD_STATE/eFuse_PumpTwo/state'],
    ['Battbox', 'eFuse_Battbox', 'CMD_STATE/eFuse_Battbox/state'],
    ['Motor Controller', 'eFuse_MC', 'CMD_STATE/eFuse_MC/state'],
    ['Spare', 'eFuse_Spare', 'CMD_STATE/eFuse_Spare/state']
  ])("the %s switch sends %s and follows the car's %s", async (name, commandKey, stateTopic) => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
    const fixture = TestBed.createComponent(EfusesPageComponent);
    fixture.autoDetectChanges();
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;
    const group = host.querySelector(`[role="group"][aria-label="${name} mode"]`)!;
    const position = (label: string) =>
      Array.from(group.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)!;

    host.querySelector<HTMLButtonElement>(`button[aria-label="Lock ${name}"]`)?.click();
    await fixture.whenStable();
    position('ON').click();
    await fixture.whenStable();
    expect(fetchSpy.mock.calls.map(([url]) => String(url))).toEqual([
      expect.stringContaining(`/config/set/${commandKey}?data=0`)
    ]);
    expect(position('ON').getAttribute('aria-pressed')).toBe('true');

    TestBed.inject(Storage).addValue(stateTopic, { values: ['2'], time: '0', unit: '' });
    await fixture.whenStable();
    expect(position('OFF').getAttribute('aria-pressed')).toBe('true');
  });
});
