import { Injectable, signal } from '@angular/core';

/**
 * The expired Faults the Charging page's reset button hid, by Fault. Kept at the root, not in the panel, so they
 * stay hidden when the page switches between its desktop and mobile layouts (each builds its own panel) or is
 * opened again.
 */
@Injectable({ providedIn: 'root' })
export class HiddenFaultsService {
  readonly keys = signal<ReadonlySet<string>>(new Set());
}
