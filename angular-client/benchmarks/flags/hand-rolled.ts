// The yardstick for flag.service.ts: the same three calls and the same behaviour (it passes the same spec, but for the
// test that reads through OpenFeature), with one signal in OpenFeature's place. flags.bench.mjs swaps it in.
import { inject, Injectable, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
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
const STORAGE_KEY = 'argos.flagsOff';

@Injectable({ providedIn: 'root' })
export class FlagService {
  private toast = inject(ToastService);
  private off = signal(loadOff());

  constructor() {
    fromEvent<StorageEvent>(window, 'storage')
      .pipe(
        filter(({ key }) => key === STORAGE_KEY || key === null),
        takeUntilDestroyed()
      )
      .subscribe(() => this.off.set(loadOff()));
  }

  turnOff = (flag: Flag): void => this.choose([...this.off(), flag]);

  turnOn = (flag: Flag): void => this.choose(this.off().filter((other) => other !== flag));

  isOn = (flag: Flag): boolean => !this.off().includes(flag);

  private choose(off: Flag[]): void {
    this.off.set(off);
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

function loadOff(): Flag[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(stored) ? ALL.filter((flag) => stored.includes(flag)) : [];
  } catch {
    return [];
  }
}
