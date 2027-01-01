import { TestBed } from '@angular/core/testing';
import { defineFeature, FeatureOptionsService } from './feature-options.service';

const SAVE = defineFeature({
  id: 'save',
  defaultOption: 'file',
  options: { link: { label: 'Link' }, file: { label: 'File' }, server: { label: 'Server' }, png: { label: 'PNG' } }
});
type SaveOption = (typeof SAVE)['defaultOption'];
const ALL: SaveOption[] = ['link', 'file', 'server', 'png'];
/** Every way to leave the four options on or off. */
const COMBINATIONS = Array.from({ length: 16 }, (_, bits) => ALL.filter((_option, i) => bits & (1 << i)));

const STORAGE_KEY = 'argos.optionsOff';

describe('FeatureOptionsService', () => {
  beforeEach(() => localStorage.clear());
  // Spec files in one worker share window (Vitest runs with isolate: false): leave storage empty.
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  const ids = (options: { id: string }[]) => options.map(({ id }) => id);
  const start = () => TestBed.inject(FeatureOptionsService);
  /** The service as a page reload would build it. */
  const reload = () => {
    TestBed.resetTestingModule();
    return start();
  };

  it('starts with every option on, in the order they are defined', () => {
    const features = start();
    expect(ids(features.shown(SAVE))).toEqual(ALL);
    expect(features.showsDefault(SAVE)).toBe(false);
  });

  it.each(COMBINATIONS.map((on) => ({ on, name: on.join(' + ') || 'nothing' })))(
    'with $name on, shows those, or the default alone when there are none',
    ({ on }) => {
      const features = start();
      for (const option of ALL) if (!on.includes(option)) features.set(SAVE, option, false);

      expect(ids(features.shown(SAVE))).toEqual(on.length > 0 ? on : ['file']);
      expect(ids(features.hidden(SAVE))).toEqual(ALL.filter((option) => !(on.length > 0 ? on : ['file']).includes(option)));
      expect(features.showsDefault(SAVE)).toBe(on.length === 0);
      expect(ALL.filter((option) => features.isOn(SAVE, option))).toEqual(on);
    }
  );

  it('leaves the default when another option is switched back on', () => {
    const features = start();
    ALL.forEach((option) => features.set(SAVE, option, false));
    features.set(SAVE, 'png', true);
    expect(ids(features.shown(SAVE))).toEqual(['png']);
  });

  it('keeps choices over a reload', () => {
    start().set(SAVE, 'link', false);
    expect(ids(reload().shown(SAVE))).toEqual(['file', 'server', 'png']);
    start().set(SAVE, 'link', true);
    expect(ids(reload().shown(SAVE))).toEqual(ALL);
  });

  it("gives each feature its own default, untouched by another feature's switches", () => {
    const EXPORT = defineFeature({
      id: 'export',
      defaultOption: 'csv',
      options: { png: { label: 'PNG' }, csv: { label: 'CSV' } }
    });
    const features = start();
    ALL.forEach((option) => features.set(SAVE, option, false));
    expect(ids(features.shown(EXPORT))).toEqual(['png', 'csv']);

    features.set(EXPORT, 'png', false);
    features.set(EXPORT, 'csv', false);
    expect(ids(features.shown(EXPORT))).toEqual(['csv']);
    expect(ids(features.shown(SAVE))).toEqual(['file']);
  });

  it('takes only one of its own options as a default', () => {
    // @ts-expect-error -- 'fax' is not one of the options
    defineFeature({ id: 'save', defaultOption: 'fax', options: { link: { label: 'Link' } } });
  });

  it.each([
    ['not JSON', '{oops'],
    ['another shape', '{"save.link":false}'],
    ['null', 'null'],
    ['a list of other things', '[1, null, {}]']
  ])('starts with every option on when the stored value is %s', (_what, stored) => {
    localStorage.setItem(STORAGE_KEY, stored);
    expect(ids(start().shown(SAVE))).toEqual(ALL);
  });

  it('ignores a stored option that no longer exists, and keeps the rest', () => {
    localStorage.setItem(STORAGE_KEY, '["save.fax","gone.link","save.link"]');
    expect(ids(start().shown(SAVE))).toEqual(['file', 'server', 'png']);
  });

  it('works for the session, and says it is not keeping choices, when storage is full', () => {
    vi.spyOn(globalThis.Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const features = start();
    expect(features.kept()).toBe(true);

    features.set(SAVE, 'link', false);
    features.set(SAVE, 'png', false);
    expect(ids(features.shown(SAVE))).toEqual(['file', 'server']);
    expect(features.kept()).toBe(false);
  });

  it('works for the session when storage is blocked altogether', () => {
    const blocked = () => {
      throw new DOMException('blocked', 'SecurityError');
    };
    vi.spyOn(globalThis.Storage.prototype, 'getItem').mockImplementation(blocked);
    vi.spyOn(globalThis.Storage.prototype, 'setItem').mockImplementation(blocked);
    const features = start();
    ALL.forEach((option) => features.set(SAVE, option, false));
    expect(ids(features.shown(SAVE))).toEqual(['file']);
    expect(features.kept()).toBe(false);
  });

  it('says choices are kept again once storage has room', () => {
    const setItem = vi.spyOn(globalThis.Storage.prototype, 'setItem').mockImplementationOnce(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const features = start();
    features.set(SAVE, 'link', false);
    features.set(SAVE, 'png', false);
    expect(setItem).toHaveBeenCalledTimes(2);
    expect(features.kept()).toBe(true);
    expect(ids(reload().shown(SAVE))).toEqual(['file', 'server']);
  });

  it('keeps a choice made in another tab when this one makes its own', () => {
    const features = start();
    localStorage.setItem(STORAGE_KEY, '["save.link"]');
    features.set(SAVE, 'png', false);
    expect(ids(features.shown(SAVE))).toEqual(['file', 'server']);
  });
});
