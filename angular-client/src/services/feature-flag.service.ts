import { inject, Injectable, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { fromEvent } from 'rxjs';
import { ToastService } from 'src/ui/toast/toast.service';

/** Every flag. A name added here is a new flag, on for everyone; one removed is forgotten. */
export const FEATURE_FLAGS = ['save-graph-link', 'save-graph-file', 'save-graph-png', 'save-graph-server'] as const;
export type FeatureFlag = (typeof FEATURE_FLAGS)[number];

const STORAGE_KEY = 'argos.flagsOff';

/**
 * Features each user can switch off, kept in their browser. Every flag is on until turned off, so only those turned
 * off are stored. isOn reads a signal: a template, computed or effect that calls it follows the flag.
 */
@Injectable({ providedIn: 'root' })
export class FeatureFlagService {
  private toast = inject(ToastService);
  private readonly off = signal(readOff());

  constructor() {
    // Another tab changed the choices (a null key is localStorage.clear()): follow it, rather than overwrite it later
    fromEvent<StorageEvent>(window, 'storage')
      .pipe(takeUntilDestroyed())
      .subscribe(({ key }) => {
        if (key === STORAGE_KEY || key === null) this.off.set(readOff());
      });
  }

  isOn = (flag: FeatureFlag): boolean => !this.off().includes(flag);

  turnOn = (flag: FeatureFlag): void => this.save(this.off().filter((other) => other !== flag));

  turnOff = (flag: FeatureFlag): void => this.save([...this.off().filter((other) => other !== flag), flag]);

  private save(off: FeatureFlag[]): void {
    this.off.set(off);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(off));
    } catch {
      this.toast.add({
        severity: 'warn',
        summary: 'Not Remembered',
        detail: "This browser's storage is full or blocked, so your choice lasts until you reload"
      });
    }
  }
}

/** The flags stored as off; none where storage is blocked or its value is corrupt. */
function readOff(): FeatureFlag[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(stored) ? FEATURE_FLAGS.filter((flag) => stored.includes(flag)) : [];
  } catch {
    return [];
  }
}
