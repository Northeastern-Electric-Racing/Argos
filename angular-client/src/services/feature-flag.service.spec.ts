import { Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ToastService } from 'src/ui/toast/toast.service';
import { FEATURE_FLAGS, FeatureFlagService } from './feature-flag.service';

const STORAGE_KEY = 'argos.flagsOff';

@Component({ template: `{{ flags.isOn('save-graph-png') ? 'on' : 'off' }}` })
class Reader {
  flags = inject(FeatureFlagService);
}

describe('FeatureFlagService', () => {
  beforeEach(() => localStorage.clear());

  /** The service as a fresh page load makes it, reading what is stored now. */
  const load = () => {
    TestBed.resetTestingModule();
    return TestBed.inject(FeatureFlagService);
  };
  const flagsOff = (flags: FeatureFlagService) => FEATURE_FLAGS.filter((flag) => !flags.isOn(flag));

  it('starts with every flag on', () => {
    expect(flagsOff(load())).toEqual([]);
  });

  it('turns one flag off and back on, leaving the others alone', () => {
    const flags = load();

    flags.turnOff('save-graph-png');
    flags.turnOff('save-graph-png');
    expect(flagsOff(flags)).toEqual(['save-graph-png']);

    flags.turnOn('save-graph-png');
    expect(flagsOff(flags)).toEqual([]);
  });

  it('remembers the choices after a reload', () => {
    const flags = load();
    flags.turnOff('save-graph-link');
    flags.turnOff('save-graph-file');
    flags.turnOn('save-graph-link');

    expect(flagsOff(load())).toEqual(['save-graph-file']);
  });

  it('updates a template that reads a flag when it is switched', async () => {
    const flags = load();
    const fixture = TestBed.createComponent(Reader);
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toBe('on');

    flags.turnOff('save-graph-png');
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toBe('off');
  });

  it.each(['{', '', 'null', '7', '"save-graph-png"', '{"save-graph-png":false}', '[1,null,{}]'])(
    'starts with every flag on when the stored value is corrupt: %s',
    (stored) => {
      localStorage.setItem(STORAGE_KEY, stored);
      const flags = load();
      expect(flagsOff(flags)).toEqual([]);

      flags.turnOff('save-graph-png');
      expect(flagsOff(load())).toEqual(['save-graph-png']);
    }
  );

  it('ignores a stored flag that no longer exists, and drops it at the next change', () => {
    localStorage.setItem(STORAGE_KEY, '["retired-feature","save-graph-png"]');
    const flags = load();
    expect(flagsOff(flags)).toEqual(['save-graph-png']);

    flags.turnOff('save-graph-link');

    expect(localStorage.getItem(STORAGE_KEY)).not.toContain('retired-feature');
  });

  it('still switches when storage is full, and says the choice will not last', () => {
    const flags = load();
    const toast = vi.spyOn(TestBed.inject(ToastService), 'add');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('', 'QuotaExceededError');
    });

    flags.turnOff('save-graph-png');

    expect(flagsOff(flags)).toEqual(['save-graph-png']);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'warn' }));
  });

  it('starts with every flag on and still switches when storage is blocked', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('', 'SecurityError');
    });
    const flags = load();
    const toast = vi.spyOn(TestBed.inject(ToastService), 'add');
    expect(flagsOff(flags)).toEqual([]);

    flags.turnOff('save-graph-png');

    expect(flagsOff(flags)).toEqual(['save-graph-png']);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'warn' }));
  });

  it("follows another tab's change, so neither tab overwrites the other's", () => {
    const flags = load();
    localStorage.setItem(STORAGE_KEY, '["save-graph-link"]');
    window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEY }));

    flags.turnOff('save-graph-png');

    expect(flagsOff(load())).toEqual(['save-graph-link', 'save-graph-png']);
  });
});
