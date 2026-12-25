import { ChangeDetectionStrategy, Component, inject, input, output } from '@angular/core';
import { UiButtonDirective } from 'src/ui/button/button.directive';
import { ToastService } from 'src/ui/toast/toast.service';
import { downloadAsFile } from 'src/utils/file.utils';
import { SaveOptionComponent } from '../save-option/save-option.component';
import { graphFileName, GraphSource, SavedGraph } from '../saved-graph.utils';
import { embedSavedGraph, readSavedGraph } from './graph-image.utils';

/**
 * Saves the graph as a PNG that also carries its data, and opens one: picked, or pasted or dropped anywhere while the
 * Save dialog is open (#862).
 */
@Component({
  selector: 'save-image',
  templateUrl: './save-image.component.html',
  host: {
    '(document:paste)': 'open($event, $event.clipboardData?.files)',
    '(document:dragover)': '$event.preventDefault()',
    '(document:drop)': 'open($event, $event.dataTransfer?.files)'
  },
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SaveOptionComponent, UiButtonDirective]
})
export class SaveImageComponent {
  graph = input.required<GraphSource>();
  opened = output<SavedGraph>();
  private toast = inject(ToastService);

  protected async save(): Promise<void> {
    const graph = this.graph().toSavedGraph();
    const image = await this.graph().toImage();
    if (!image) return;
    const png = await embedSavedGraph(new Uint8Array(await image.arrayBuffer()), graph);
    downloadAsFile(graphFileName('png'), png, 'image/png');
  }

  protected async open(event: Event, files?: FileList | null): Promise<void> {
    const image = Array.from(files ?? []).find((file) => file.type.startsWith('image/'));
    // Leaves other pastes alone, such as text into a field
    if (!image) return;
    event.preventDefault();
    const saved = await readSavedGraph(new Uint8Array(await image.arrayBuffer()));
    if (saved) {
      this.opened.emit(saved);
      return;
    }
    this.toast.add({
      severity: 'error',
      summary: 'No graph in this image',
      detail: 'Only a PNG saved from an Argos graph can be reopened, and only if it was not re-encoded when shared.'
    });
  }

  protected openPicked(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.open(event, input.files);
    input.value = '';
  }
}
