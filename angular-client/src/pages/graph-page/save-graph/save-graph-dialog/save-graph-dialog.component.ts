import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FeatureFlag, FeatureFlagService } from 'src/services/feature-flag.service';
import { UiButtonDirective } from 'src/ui/button/button.directive';
import { UiSwitchComponent } from 'src/ui/switch/switch.component';
import { ToastService } from 'src/ui/toast/toast.service';
import { SaveFileComponent } from '../save-file/save-file.component';
import { SaveImageComponent } from '../save-image/save-image.component';
import { SaveLinkComponent } from '../save-link/save-link.component';
import { SaveOptionComponent } from '../save-option/save-option.component';
import { SaveServerComponent } from '../save-server/save-server.component';
import type { GraphSource, SavedGraph } from '../saved-graph.utils';

/**
 * The ways to save a graph, each behind its flag, and the switches for them. Closes with the graph to open, if any.
 *
 * An option's component is only ever named inside its @defer block, so its code is a chunk of its own. The @if around
 * the block is what follows the flag: a @defer block loads once and never unloads, so it can't take an option away.
 * `ng serve` puts every option in the page's own file unless run with --no-hmr, so check loading there or in a build.
 */
@Component({
  selector: 'save-graph-dialog',
  templateUrl: './save-graph-dialog.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NgTemplateOutlet,
    UiButtonDirective,
    UiSwitchComponent,
    SaveOptionComponent,
    SaveLinkComponent,
    SaveFileComponent,
    SaveImageComponent,
    SaveServerComponent
  ]
})
export class SaveGraphDialogComponent {
  private ref = inject<DialogRef<SavedGraph>>(DialogRef);
  private toast = inject(ToastService);
  protected readonly graph = inject<{ graph: GraphSource }>(DIALOG_DATA).graph;
  protected readonly flags = inject(FeatureFlagService);

  protected readonly options: readonly { flag: FeatureFlag; name: string }[] = [
    { flag: 'save-link', name: 'Link' },
    { flag: 'save-file', name: 'File' },
    { flag: 'save-image', name: 'Image' },
    { flag: 'save-server', name: 'Server' }
  ];
  protected readonly onCount = computed(() => this.options.filter(({ flag }) => this.flags.isOn(flag)).length);
  protected readonly summary = computed(() => {
    const total = this.options.length;
    return `${this.onCount() === total ? 'All' : `${this.onCount()} of`} ${total} ways to save are on`;
  });
  /** Whether the switches are shown; from the start when they are all there is to use. */
  protected readonly choosing = signal(this.onCount() === 0);

  protected toggle(flag: FeatureFlag, on: boolean): void {
    if (on) this.flags.turnOn(flag);
    else this.flags.turnOff(flag);
  }

  protected close(opened: SavedGraph): void {
    this.ref.close(opened);
  }

  /** A @defer block that failed stays failed until the page reloads. Offline, reloading would lose the whole app. */
  protected async reload(): Promise<void> {
    try {
      await fetch(location.href, { method: 'HEAD', cache: 'no-store' });
    } catch {
      this.toast.add({ severity: 'warn', summary: 'Still offline', detail: 'Reload once Argos can be reached.' });
      return;
    }
    this.reloadPage();
  }

  private reloadPage = (): void => location.reload();
}
