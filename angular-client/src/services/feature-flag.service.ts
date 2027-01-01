import { Injectable, signal } from '@angular/core';

/** Every feature a user can turn off. */
export const FEATURE_FLAGS = ['save-link', 'save-file', 'save-image', 'save-server'] as const;
export type FeatureFlag = (typeof FEATURE_FLAGS)[number];

const STORAGE_KEY = 'argos.flagsOff';

/**
 * The features this browser's user has turned off. Every flag starts on, so only the ones turned off are stored: a new
 * flag, a stored one that no longer exists and a corrupt value all read as on.
 */
@Injectable({ providedIn: 'root' })
export class FeatureFlagService {
  private readonly off = signal(readOff());
  private readonly stored = signal(true);
  /** False while the browser refuses to store the choices (full or blocked), so a reload would lose them. */
  readonly kept = this.stored.asReadonly();

  /** Whether a feature is on; reads a signal, so a template or computed that calls it follows changes. */
  isOn = (flag: FeatureFlag): boolean => !this.off().includes(flag);

  turnOn = (flag: FeatureFlag): void => this.setOff(this.off().filter((other) => other !== flag));

  turnOff = (flag: FeatureFlag): void => this.setOff([...this.off().filter((other) => other !== flag), flag]);

  private setOff(off: FeatureFlag[]): void {
    this.off.set(off);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(off));
      this.stored.set(true);
    } catch {
      this.stored.set(false);
    }
  }
}

function readOff(): FeatureFlag[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(stored) ? FEATURE_FLAGS.filter((flag) => stored.includes(flag)) : [];
  } catch {
    return [];
  }
}
