import { DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, output } from '@angular/core';
import { take } from 'rxjs';
import { ButtonComponent } from 'src/components/argos-button/argos-button.component';
import { FeatureFlagService } from 'src/services/feature-flag.service';
import { UiDialogService } from 'src/ui/dialog/dialog.service';
import { SaveFileComponent } from '../save-file/save-file.component';
import { SaveGraphDialogComponent } from '../save-graph-dialog/save-graph-dialog.component';
import { SaveImageComponent } from '../save-image/save-image.component';
import { SaveLinkComponent } from '../save-link/save-link.component';
import { SaveServerComponent } from '../save-server/save-server.component';
import type { GraphSource, SavedGraph } from '../saved-graph.utils';

/** Opens the Save dialog, and fetches the options switched on ahead of it, while the page is idle. */
@Component({
  selector: 'save-graph-button',
  templateUrl: './save-graph-button.component.html',
  host: { class: 'contents' },
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ButtonComponent, SaveLinkComponent, SaveFileComponent, SaveImageComponent, SaveServerComponent]
})
export class SaveGraphButtonComponent {
  graph = input.required<GraphSource>();
  /** A saved graph the user opened from the dialog. */
  opened = output<SavedGraph>();
  protected readonly flags = inject(FeatureFlagService);
  private dialog = inject(UiDialogService);
  private ref?: DialogRef<SavedGraph>;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.ref?.close());
  }

  protected openDialog = (): void => {
    this.ref = this.dialog.open<SavedGraph>(SaveGraphDialogComponent, {
      header: 'Save or Open Graph',
      width: '640px',
      top: '6vh',
      data: { graph: this.graph() }
    });
    // eslint-disable-next-line rxjs-angular-x/prefer-takeuntil -- one-shot dialog result; the dialog closes on destroy
    this.ref.closed.pipe(take(1)).subscribe((graph) => graph && this.opened.emit(graph));
  };
}
