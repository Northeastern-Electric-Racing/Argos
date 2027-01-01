import { TestBed } from '@angular/core/testing';
import { FEATURE_FLAGS, FeatureFlagService } from './feature-flag.service';

const STORAGE_KEY = 'argos.flagsOff';

describe('FeatureFlagService', () => {
  beforeEach(() => localStorage.clear());

  /** A service as a page load makes it, reading what the browser has stored. */
  function load(): FeatureFlagService {
    TestBed.resetTestingModule();
    return TestBed.inject(FeatureFlagService);
  }
  const on = (flags: FeatureFlagService) => FEATURE_FLAGS.filter((flag) => flags.isOn(flag));

  it('has every flag on until it is turned off', () => {
    expect(on(load())).toEqual([...FEATURE_FLAGS]);
  });

  it('keeps a flag turned off, and one turned back on, across reloads', () => {
    const flags = load();
    flags.turnOff('save-link');
    flags.turnOff('save-image');
    flags.turnOn('save-image');

    expect(on(flags)).toEqual(['save-file', 'save-image', 'save-server']);
    expect(on(load())).toEqual(['save-file', 'save-image', 'save-server']);
  });

  it('stores a flag turned off twice once', () => {
    const flags = load();
    flags.turnOff('save-link');
    flags.turnOff('save-link');

    expect(localStorage.getItem(STORAGE_KEY)).toBe('["save-link"]');
  });

  it.each(['not json', '{"save-link":false}', 'null', '7', '[null, 3, {}]'])(
    'reads corrupt choices (%s) as all on',
    (stored) => {
      localStorage.setItem(STORAGE_KEY, stored);

      expect(on(load())).toEqual([...FEATURE_FLAGS]);
    }
  );

  it('ignores a stored flag that no longer exists, and drops it on the next change', () => {
    localStorage.setItem(STORAGE_KEY, '["save-hologram","save-file"]');
    const flags = load();
    expect(on(flags)).toEqual(['save-link', 'save-image', 'save-server']);

    flags.turnOff('save-link');

    expect(localStorage.getItem(STORAGE_KEY)).toBe('["save-file","save-link"]');
  });

  it('still switches flags when storage is full, and says they are not kept', () => {
    const flags = load();
    expect(flags.kept()).toBe(true);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });

    flags.turnOff('save-link');

    expect(flags.isOn('save-link')).toBe(false);
    expect(flags.kept()).toBe(false);
  });

  it('says choices are kept again once storing one works', () => {
    const flags = load();
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    flags.turnOff('save-link');
    expect(setItem).toHaveBeenCalled();

    flags.turnOff('save-file');

    expect(flags.kept()).toBe(true);
    expect(on(load())).toEqual(['save-image', 'save-server']);
  });

  it('starts with every flag on when the browser blocks storage', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });

    expect(on(load())).toEqual([...FEATURE_FLAGS]);
  });
});
