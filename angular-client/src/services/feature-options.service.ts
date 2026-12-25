import { Injectable, signal } from '@angular/core';

/** A feature with several options, each of which a user can switch off. */
export interface Feature<Id extends string = string, Option extends { label: string } = { label: string }> {
  /** Names the feature where choices are kept, so renaming it switches its options back on. */
  id: string;
  /** The option still shown when the user has switched every one off. Pick one that can't fail. */
  defaultOption: NoInfer<Id>;
  /** In the order they are shown. */
  options: Record<Id, Option>;
}

/** Types a feature, so its default has to be one of its own options. */
export const defineFeature = <Id extends string, Option extends { label: string }>(feature: Feature<Id, Option>) => feature;

const STORAGE_KEY = 'argos.optionsOff';

/** An option as it is read, with its id. */
export type FeatureOption<Id extends string, Option> = Option & { id: Id };

const flag = (feature: Feature, option: string) => `${feature.id}.${option}`;

/** The flags kept as off; none when there is nothing usable to read, so every option is on. */
function readOff(): ReadonlySet<string> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return new Set(Array.isArray(stored) ? stored.filter((name) => typeof name === 'string') : []);
  } catch {
    return new Set();
  }
}

/**
 * Which of a feature's options this browser's user has switched off. Every option starts on, and only the ones
 * switched off are kept, so a new option is on for everyone and a removed one is never looked up. A feature is never
 * empty: with every option off, its default is shown. The methods read a signal, so templates and computeds follow it.
 */
@Injectable({ providedIn: 'root' })
export class FeatureOptionsService {
  private readonly off = signal(readOff());
  private readonly lastWriteKept = signal(true);

  /** False while the browser refuses to store choices (full or blocked storage); they then last until a reload. */
  readonly kept = this.lastWriteKept.asReadonly();

  isOn = <Id extends string>(feature: Feature<Id>, option: Id): boolean => !this.off().has(flag(feature, option));

  /** The options to show: those switched on or, when there are none, the default alone. */
  shown = <Id extends string, Option extends { label: string }>(
    feature: Feature<Id, Option>
  ): FeatureOption<Id, Option>[] => {
    const usingDefault = this.showsDefault(feature);
    return this.all(feature).filter(({ id }) => (usingDefault ? id === feature.defaultOption : this.isOn(feature, id)));
  };

  /** The options out of sight, for the hint that offers them back. */
  hidden = <Id extends string, Option extends { label: string }>(
    feature: Feature<Id, Option>
  ): FeatureOption<Id, Option>[] => {
    const shown = new Set(this.shown(feature).map(({ id }) => id));
    return this.all(feature).filter(({ id }) => !shown.has(id));
  };

  /** Whether every option is off, so the default is standing in. */
  showsDefault = <Id extends string>(feature: Feature<Id>): boolean =>
    this.all(feature).every(({ id }) => !this.isOn(feature, id));

  /** Switches an option on or off, for this browser. */
  set = <Id extends string>(feature: Feature<Id>, option: Id, on: boolean): void => {
    // Changes what is stored rather than what this tab last read, so it keeps choices made in another tab
    const off = new Set(this.kept() ? readOff() : this.off());
    if (on) off.delete(flag(feature, option));
    else off.add(flag(feature, option));
    this.off.set(off);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify([...off]));
      this.lastWriteKept.set(true);
    } catch {
      this.lastWriteKept.set(false);
    }
  };

  private all = <Id extends string, Option extends { label: string }>(
    feature: Feature<Id, Option>
  ): FeatureOption<Id, Option>[] => (Object.keys(feature.options) as Id[]).map((id) => ({ ...feature.options[id], id }));
}
