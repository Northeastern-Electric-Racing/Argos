import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, ElementRef, OnInit, inject, signal, viewChild } from '@angular/core';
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
import { downloadAsFile, readTextFile } from 'src/utils/file.utils';
import { parseSavedGraphFile, SavedGraph, SavedGraphFormat, SavedGraphSummary } from 'src/utils/saved-graph.utils';

interface SavedGraphsDialogData {
  /** Snapshots the graph on screen, or null when there is none to save (live, or nothing loaded) */
  snapshot: () => SavedGraphFormat | null;
}

/**
 * The graphs saved on this scylla-server: save the one on screen, open, export or delete one, or upload an exported
 * one. Closes with the graph to open, or null.
 */
@Component({
  selector: 'saved-graphs-dialog',
  templateUrl: './saved-graphs-dialog.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, UiButtonDirective, UiInputDirective, UiLabelDirective]
})
export class SavedGraphsDialogComponent implements OnInit {
  private ref = inject(DialogRef);
  private toast = inject(ToastService);
  private confirm = inject(ConfirmService);
  // Taken on Save, not on open: the graph can still be loading (or reloading) when the dialog opens
  private readonly snapshot = inject<SavedGraphsDialogData>(DIALOG_DATA).snapshot;
  protected readonly field = fieldClasses;
  protected readonly table = {
    table: cx(tableClass(), tw('table-fixed')),
    nameHead: headerCellClass(),
    savedHead: cx(headerCellClass(), tw('w-40')),
    actionsHead: cx(headerCellClass('md', { align: 'right' }), tw('w-60 max-[600px]:w-auto')),
    cell: cellClass()
  };

  graphs = signal<SavedGraphSummary[]>([]);
  newName = signal('');
  saving = signal(false);
  nothingToSave = signal(false);
  // Counts the list requests, so one answering after a later one can't replace its newer list
  private listRequests = 0;
  private fileInput = viewChild<ElementRef<HTMLInputElement>>('fileInput');

  ngOnInit(): void {
    this.refresh();
  }

  private async refresh(): Promise<void> {
    const request = ++this.listRequests;
    const graphs = await requestJson<SavedGraphSummary[]>(this.toast, 'Saved Graphs Unavailable', listSavedGraphs);
    if (graphs && request === this.listRequests) this.graphs.set(graphs);
  }

  async onSave(): Promise<void> {
    const name = this.newName().trim();
    if (name.length === 0 || this.saving()) return;
    const snapshot = this.snapshot();
    this.nothingToSave.set(snapshot === null);
    if (!snapshot) return;
    if (await this.save(() => saveGraph(name, snapshot))) {
      this.toast.add({ severity: 'success', summary: 'Graph Saved', detail: name });
      this.newName.set('');
      await this.refresh();
    }
  }

  async onOpen(summary: SavedGraphSummary): Promise<void> {
    const loaded = await this.load(summary);
    if (loaded) this.ref.close(loaded);
  }

  async onExport(summary: SavedGraphSummary): Promise<void> {
    const loaded = await this.load(summary);
    if (!loaded) return;
    const filename = `${loaded.name.replace(/[\\/:*?"<>|]/g, '_').trim() || 'graph'}.json`;
    downloadAsFile(filename, JSON.stringify(loaded), 'application/json;charset=utf-8;');
  }

  onDelete(summary: SavedGraphSummary): void {
    this.confirm.confirm({
      message: `Delete "${summary.name}" for everyone using this server?`,
      header: 'Delete Saved Graph',
      acceptLabel: 'Delete',
      rejectLabel: 'Cancel',
      danger: true,
      accept: async () => {
        if (await requestJson(this.toast, 'Delete Failed', () => deleteSavedGraph(summary.id))) await this.refresh();
      }
    });
  }

  onUploadClick(): void {
    this.fileInput()?.nativeElement.click();
  }

  async onFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    input.value = '';

    const uploaded = parseSavedGraphFile(await readTextFile(file, '.json').catch(() => ''));
    if (!uploaded) {
      this.toast.add({ severity: 'error', summary: 'Invalid File', detail: 'Not an exported saved graph' });
      return;
    }
    if (await this.save(() => saveGraph(uploaded.name, uploaded.graph))) {
      this.toast.add({ severity: 'success', summary: 'Graph Uploaded', detail: uploaded.name });
      await this.refresh();
    }
  }

  onClose(): void {
    this.ref.close(null);
  }

  private load(summary: SavedGraphSummary): Promise<SavedGraph | null> {
    return requestJson<SavedGraph>(this.toast, 'Load Failed', () => getSavedGraph(summary.id));
  }

  // One save at a time: there is no upsert, so a second click or Enter while one saves would save it twice
  private async save(send: () => Promise<Response>): Promise<SavedGraphSummary | null> {
    if (this.saving()) return null;
    this.saving.set(true);
    const saved = await requestJson<SavedGraphSummary>(this.toast, 'Save Failed', send);
    this.saving.set(false);
    return saved;
  }

  protected formatSavedAt(ms: number): string {
    return new Date(ms).toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' });
  }
}
