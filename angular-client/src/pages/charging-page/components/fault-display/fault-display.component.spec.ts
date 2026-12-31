import { ComponentFixture, TestBed } from '@angular/core/testing';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { FaultService } from 'src/services/fault.service';
import { FaultData } from 'src/utils/types.utils';
import FaultDisplayComponent from './fault-display.component';

/** A colour token's #rrggbb value, read from the theme (jsdom loads no CSS). */
const theme = readFileSync(resolve(process.cwd(), 'src/styles/theme.css'), 'utf8');
const token = (name: string): string => {
  const hex = theme.match(new RegExp(`--color-${name}:\\s*(#[0-9a-f]{3,6})\\b`, 'i'))?.[1] ?? '';
  return hex.length === 4 ? '#' + [...hex.slice(1)].map((c) => c + c).join('') : hex;
};
/** WCAG contrast of two #rrggbb colours. */
const contrast = (a: string, b: string): number => {
  const luminance = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const v = parseInt(hex.slice(i, i + 2), 16) / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/** A Fault as the feed sends it, raised `at` seconds into the run. */
const fault = (node: string, name: string, at: number, expired = false): FaultData => ({
  node,
  name,
  occurredAt: new Date(2026, 0, 1, 12, 0, at),
  lastSeen: new Date(2026, 0, 1, 12, 0, at),
  expired
});

describe('FaultDisplayComponent', () => {
  let fixture: ComponentFixture<FaultDisplayComponent>;
  let faultService: FaultService;

  /** The feed sends its whole list of recent Faults, as scylla-server does every second. */
  const send = (...faults: FaultData[]) => {
    faultService.addFault(faults);
    fixture.detectChanges();
  };
  const rows = (): HTMLElement[] => [...fixture.nativeElement.querySelectorAll('[data-fault]')];
  const names = () => rows().map((r) => r.dataset['fault']);
  const reset = (): HTMLButtonElement => fixture.nativeElement.querySelector('button[aria-label="Hide the expired faults"]');

  beforeEach(() => {
    faultService = TestBed.inject(FaultService);
    fixture = TestBed.createComponent(FaultDisplayComponent);
    fixture.detectChanges();
  });

  it('shows the BMS and charger Faults from the fault feed, and no other CAN node', () => {
    send(
      fault('Bms', 'Critical/Cell_Voltage_Low', 1),
      fault('Dti', 'Overvoltage', 2),
      fault('Charger', 'OverTemp', 3),
      fault('Mpu', 'Brake_Fault', 4)
    );

    expect(rows().map((r) => [...r.querySelectorAll('typography, span')].map((el) => el.textContent?.trim()))).toEqual([
      ['Charger', 'Over Temp', '12:00:03', 'Active'],
      ['BMS', 'Cell Voltage Low', '12:00:01', 'Active']
    ]);
  });

  it('shows a BMS or charger Fault the client has never heard of', () => {
    send(fault('Bms', 'Critical/Some_New_Fault', 1), fault('Charger', 'BrandNewThing', 2));

    expect(names()).toEqual(['Brand New Thing', 'Some New Fault']);
  });

  it('names each Fault in words, without its severity', () => {
    send(
      fault('Bms', 'Critical/Pack_too_hot', 1),
      fault('Bms', 'Critical/CCL_Enforce', 2),
      fault('Charger', 'CommTimeout', 3),
      fault('Charger', 'WrongBatConnection', 4)
    );

    expect(names()).toEqual(['Wrong Bat Connection', 'Comm Timeout', 'CCL Enforce', 'Pack Too Hot']);
  });

  it('lists the newest Fault first, whatever order the feed sends', () => {
    send(fault('Bms', 'Critical/A_Fault', 5), fault('Bms', 'Critical/B_Fault', 9), fault('Charger', 'CFault', 1));

    expect(names()).toEqual(['B Fault', 'A Fault', 'C Fault']);
  });

  it('highlights active Faults and keeps expired ones listed, dimmed', () => {
    send(fault('Bms', 'Critical/Pack_too_hot', 1, true), fault('Charger', 'OverTemp', 2));

    expect(rows().map((r) => [r.dataset['fault'], r.dataset['active']])).toEqual([
      ['Over Temp', 'true'],
      ['Pack Too Hot', 'false']
    ]);
    expect(rows()[0].textContent).toContain('Active');
    expect(rows()[1].textContent).toContain('Expired');
  });

  it('puts white text only on a fill at least as dark as accent-strong (CONTEXT.md), so an active row reads at AA', () => {
    expect(token('on-fault')).toBe('#ffffff');
    expect(contrast(token('on-fault'), token('fault'))).toBeGreaterThanOrEqual(
      contrast(token('on-accent'), token('accent-strong'))
    );
  });

  it('hides the expired Faults with a named button, keeping the active ones', () => {
    send(fault('Bms', 'Critical/Pack_too_hot', 1, true), fault('Charger', 'OverTemp', 2));

    reset().click();
    fixture.detectChanges();

    expect(names()).toEqual(['Over Temp']);
  });

  it('keeps hidden Faults hidden when the feed resends them', () => {
    const expired = fault('Bms', 'Critical/Pack_too_hot', 1, true);
    send(expired, fault('Charger', 'OverTemp', 2));
    reset().click();

    send({ ...expired }, fault('Charger', 'OverTemp', 2));

    expect(names()).toEqual(['Over Temp']);
  });

  it('shows, dimmed, an active Fault that expires after the reset', () => {
    send(fault('Charger', 'OverTemp', 2));
    reset().click();

    send(fault('Charger', 'OverTemp', 2, true));

    expect(rows().map((r) => [r.dataset['fault'], r.dataset['active']])).toEqual([['Over Temp', 'false']]);
  });

  it('shows a Fault that recurs after it was hidden, as a new Fault', () => {
    send(fault('Bms', 'Critical/Pack_too_hot', 1, true));
    reset().click();

    send(fault('Bms', 'Critical/Pack_too_hot', 1, true), fault('Bms', 'Critical/Pack_too_hot', 20));

    expect(rows().map((r) => [r.dataset['fault'], r.dataset['active']])).toEqual([['Pack Too Hot', 'true']]);
  });

  it('keeps hidden Faults hidden in a new panel, as when the page switches layout or is opened again', () => {
    send(fault('Bms', 'Critical/Pack_too_hot', 1, true), fault('Charger', 'OverTemp', 2));
    reset().click();
    fixture.destroy();

    fixture = TestBed.createComponent(FaultDisplayComponent);
    fixture.detectChanges();

    expect(names()).toEqual(['Over Temp']);
  });
});
