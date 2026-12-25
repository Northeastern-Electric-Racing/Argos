import { inject, Injectable } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FeatureFlagService, InMemoryProvider, OpenFeature } from '@openfeature/angular-sdk';
import { filter, fromEvent } from 'rxjs';
import { ToastService } from 'src/ui/toast/toast.service';

/** Every flag, named and described as its switch shows it. Add one here and it ships on. */
export const FLAGS = {
  'save-graph-link': { name: 'Copy a link', description: 'The link holds the data itself. Paste it anywhere.' },
  'save-graph-file': { name: 'Download a file', description: 'Every point as JSON, to open here again.' },
  'save-graph-server': { name: 'Save on this server', description: 'Everyone using this Argos can open it.' },
  'save-graph-image': { name: 'Download a picture', description: 'A PNG that also holds the data, to open here again.' }
} as const;

export type Flag = keyof typeof FLAGS;

const ALL = Object.keys(FLAGS) as Flag[];
/** Only the flags switched off are stored, so a flag added later starts on. */
const STORAGE_KEY = 'argos.flagsOff';

/**
 * Feature flags each user sets for their own browser: turnOff, turnOn and isOn, the same everywhere. OpenFeature
 * answers the reads. It has no call that sets a flag, so this feeds its in-memory provider and keeps the choices in
 * localStorage.
 */
@Injectable({ providedIn: 'root' })
export class FlagService {
  private toast = inject(ToastService);
  private off = loadOff();
  private provider = new InMemoryProvider(toConfiguration(this.off));
  private values = this.connect();

  constructor() {
    // Another tab's choice; the key is null when it cleared all storage
    fromEvent<StorageEvent>(window, 'storage')
      .pipe(
        filter(({ key }) => key === STORAGE_KEY || key === null),
        takeUntilDestroyed()
      )
      .subscribe(() => this.apply(loadOff()));
  }

  turnOff = (flag: Flag): void => this.choose([...this.off, flag]);

  turnOn = (flag: Flag): void => this.choose(this.off.filter((other) => other !== flag));

  /** Reads a signal, so a template, computed or effect that calls this follows the flag. */
  isOn = (flag: Flag): boolean => this.values[flag]().value;

  /** Registers the provider, then subscribes to each flag once for the whole app. */
  private connect() {
    OpenFeature.setProvider(this.provider);
    const openFeature = inject(FeatureFlagService);
    return mapFlags((flag) => toSignal(openFeature.getBooleanDetails(flag, true), { requireSync: true }));
  }

  private apply(off: Flag[]): void {
    this.off = off;
    this.provider.putConfiguration(toConfiguration(off));
  }

  private choose(off: Flag[]): void {
    this.apply(off);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(off));
    } catch {
      this.toast.add({
        severity: 'warn',
        summary: 'Choice not kept',
        detail: "This browser's storage is full or blocked, so it lasts until you reload."
      });
    }
  }
}

const mapFlags = <T>(value: (flag: Flag) => T) =>
  Object.fromEntries(ALL.map((flag) => [flag, value(flag)])) as Record<Flag, T>;

const toConfiguration = (off: Flag[]) =>
  mapFlags((flag) => ({
    variants: { on: true, off: false },
    defaultVariant: off.includes(flag) ? 'off' : 'on',
    disabled: false
  }));

/** The flags stored as off, without any that no longer exist; none if the value is missing, corrupt or blocked. */
function loadOff(): Flag[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(stored) ? ALL.filter((flag) => stored.includes(flag)) : [];
  } catch {
    return [];
  }
}
