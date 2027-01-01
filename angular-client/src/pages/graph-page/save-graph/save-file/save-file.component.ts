import { ChangeDetectionStrategy, Component, inject, input, output } from '@angular/core';
import { UiButtonDirective } from 'src/ui/button/button.directive';
import { ToastService } from 'src/ui/toast/toast.service';
import { downloadAsFile, readTextFile } from 'src/utils/file.utils';
import { SaveOptionComponent } from '../save-option/save-option.component';
import { graphFileName, GraphSource, SavedGraph } from '../saved-graph.utils';
import { parseSavedGraph, savedGraphToJson } from './graph-file.utils';

/** Saves the graph to a file, and opens one: a saved graph, or a Save CSV export (#860). */
@Component({
  selector: 'save-file',
  templateUrl: './save-file.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SaveOptionComponent, UiButtonDirective]
})
export class SaveFileComponent {
  graph = input.required<GraphSource>();
  opened = output<SavedGraph>();
  private toast = inject(ToastService);

  protected save(): void {
    downloadAsFile(graphFileName('json'), savedGraphToJson(this.graph().toSavedGraph()), 'application/json');
  }

  protected async open(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    input.value = '';
    try {
      this.opened.emit(parseSavedGraph(await readTextFile(file, ['.json', '.csv']), file.name));
    } catch (error) {
      this.toast.add({ severity: 'error', summary: 'Cannot Open Graph', detail: (error as Error).message });
    }
  }
}
