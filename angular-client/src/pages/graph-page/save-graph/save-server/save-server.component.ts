import { ChangeDetectionStrategy, Component, inject, input, OnInit, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { deleteSavedGraph, getSavedGraph, listSavedGraphs, saveGraph } from 'src/api/saved-graph.api';
import { UiButtonDirective } from 'src/ui/button/button.directive';
import { ConfirmService } from 'src/ui/confirm/confirm.service';
import { UiInputDirective, UiLabelDirective } from 'src/ui/field/field.directive';
import { fieldClasses } from 'src/ui/recipes/field';
import { cellClass, headerCellClass, tableClass } from 'src/ui/recipes/table';
import { cx, tw } from 'src/ui/recipes/tw';
import { ToastService } from 'src/ui/toast/toast.service';
import { requestJson } from 'src/utils/api.utils';
import { SaveOptionComponent } from '../save-option/save-option.component';
import type { GraphSource, SavedGraph } from '../saved-graph.utils';
import { fromServerGraph, ServerGraph, ServerGraphSummary, toServerGraph } from './graph-server.utils';

/** Saves the graph through scylla-server for everyone using it, and lists, opens and deletes the ones there (#861). */
@Component({
  selector: 'save-server',
  templateUrl: './save-server.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, SaveOptionComponent, UiButtonDirective, UiInputDirective, UiLabelDirective]
})
export class SaveServerComponent implements OnInit {
  graph = input.required<GraphSource>();
  opened = output<SavedGraph>();
  private toast = inject(ToastService);
  private confirm = inject(ConfirmService);
  protected readonly field = fieldClasses;
  protected readonly table = {
    table: cx(tableClass(), tw('table-fixed')),
    nameHead: headerCellClass(),
    savedHead: cx(headerCellClass(), tw('w-40')),
    actionsHead: cx(headerCellClass('md', { align: 'right' }), tw('w-44 max-[600px]:w-auto')),
    cell: cellClass()
  };

  /** The server's list, or null while it has not answered or could not. */
  protected graphs = signal<ServerGraphSummary[] | null>(null);
  protected newName = signal('');
  protected saving = signal(false);
  // Counts the list requests, so one answering after a later one can't replace its newer list
  private listRequests = 0;

  ngOnInit(): void {
    this.refresh();
  }

  private async refresh(): Promise<void> {
    const request = ++this.listRequests;
    const graphs = await requestJson<ServerGraphSummary[]>(this.toast, 'Saved Graphs Unavailable', listSavedGraphs);
    if (graphs && request === this.listRequests) this.graphs.set(graphs);
  }

  // One save at a time: there is no upsert, so a second click or Enter while one saves would save it twice
  protected async save(): Promise<void> {
    const name = this.newName().trim();
    if (name.length === 0 || this.saving() || !this.graph().hasData()) return;
    const graph = toServerGraph(this.graph().toSavedGraph());
    this.saving.set(true);
    const saved = await requestJson<ServerGraphSummary>(this.toast, 'Save Failed', () => saveGraph(name, graph));
    this.saving.set(false);
    if (!saved) return;
    this.toast.add({ severity: 'success', summary: 'Graph Saved', detail: name });
    this.newName.set('');
    await this.refresh();
  }

  protected async open({ id, name }: ServerGraphSummary): Promise<void> {
    const loaded = await requestJson<{ graph: ServerGraph }>(this.toast, 'Load Failed', () => getSavedGraph(id));
    if (loaded) this.opened.emit({ ...fromServerGraph(loaded.graph), source: name });
  }

  protected delete({ id, name }: ServerGraphSummary): void {
    this.confirm.confirm({
      message: `Delete "${name}" for everyone using this server?`,
      header: 'Delete Saved Graph',
      acceptLabel: 'Delete',
      rejectLabel: 'Cancel',
      danger: true,
      accept: async () => {
        if (await requestJson(this.toast, 'Delete Failed', () => deleteSavedGraph(id))) await this.refresh();
      }
    });
  }

  protected formatSavedAt(ms: number): string {
    return new Date(ms).toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' });
  }
}
