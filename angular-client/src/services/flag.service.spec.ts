import { computed } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { OpenFeature } from '@openfeature/angular-sdk';
import { ToastService } from 'src/ui/toast/toast.service';
import { FLAGS, Flag, FlagService } from './flag.service';

const STORAGE_KEY = 'argos.flagsOff';
const ALL = Object.keys(FLAGS) as Flag[];
const [first, second] = ALL;

describe('FlagService', () => {
  /** The service as a freshly loaded page has it, reading what the last one stored. */
  const load = () => {
    TestBed.resetTestingModule();
    return TestBed.inject(FlagService);
  };
  const on = (flags: FlagService) => ALL.filter((flag) => flags.isOn(flag));

  // Spec files in one worker share window (Vitest runs with isolate: false): leave storage empty.
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  it('starts with every flag on', () => {
    expect(on(load())).toEqual(ALL);
  });

  it('turns one flag off, and on again, leaving the rest alone', () => {
    const flags = load();
    flags.turnOff(first);
    expect(on(flags)).toEqual(ALL.filter((flag) => flag !== first));
    flags.turnOn(first);
    expect(on(flags)).toEqual(ALL);
  });

  it('keeps choices across a reload', () => {
    const flags = load();
    flags.turnOff(first);
    flags.turnOff(second);
    flags.turnOn(first);
    expect(on(load())).toEqual(ALL.filter((flag) => flag !== second));
  });

  it('updates whatever read the flag, as a signal does', () => {
    const flags = load();
    const label = computed(() => (flags.isOn(first) ? 'on' : 'off'));
    expect(label()).toBe('on');
    flags.turnOff(first);
    expect(label()).toBe('off');
  });

  it('serves the same answer to anything reading through OpenFeature', () => {
    const flags = load();
    const client = OpenFeature.getClient();
    expect(client.getBooleanDetails(first, false)).toMatchObject({ value: true, reason: 'STATIC' });
    flags.turnOff(first);
    expect(client.getBooleanValue(first, true)).toBe(false);
  });

  it.each(['not json', '{}', 'null', '[1, null, {}]', '""'])(
    'has every flag on when %s is stored, and stores over it',
    (raw) => {
      localStorage.setItem(STORAGE_KEY, raw);
      const flags = load();
      expect(on(flags)).toEqual(ALL);
      flags.turnOff(first);
      expect(on(load())).not.toContain(first);
    }
  );

  it('ignores a stored flag that no longer exists, keeps the others, and drops it at the next choice', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(['retired-flag', first]));
    const flags = load();
    expect(on(flags)).toEqual(ALL.filter((flag) => flag !== first));
    flags.turnOff(second);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual([first, second]);
  });

  it('follows a choice made in another tab', () => {
    const flags = load();
    localStorage.setItem(STORAGE_KEY, JSON.stringify([first]));
    window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEY }));
    expect(flags.isOn(first)).toBe(false);
    localStorage.clear();
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    expect(flags.isOn(first)).toBe(true);
  });

  it('still switches with storage blocked or full, and says the choice will not be kept', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const flags = load();
    const toast = vi.spyOn(TestBed.inject(ToastService), 'add');
    expect(on(flags)).toEqual(ALL);
    flags.turnOff(first);
    expect(flags.isOn(first)).toBe(false);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'warn' }));
  });
});
