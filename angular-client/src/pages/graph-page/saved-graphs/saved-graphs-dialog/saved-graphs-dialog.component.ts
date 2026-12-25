import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, OnInit, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { UiButtonDirective } from 'src/ui/button/button.directive';
import { ConfirmService } from 'src/ui/confirm/confirm.service';
import { UiInputDirective, UiLabelDirective } from 'src/ui/field/field.directive';
import { fieldClasses } from 'src/ui/recipes/field';
import { cellClass, headerCellClass, tableClass } from 'src/ui/recipes/table';
import { cx, tw } from 'src/ui/recipes/tw';
import { ToastService } from 'src/ui/toast/toast.service';
import { downloadAsFile } from 'src/utils/file.utils';
import { GraphSnapshot } from '../graph-snapshot.utils';
import { SavedGraphSummary } from '../graph-store';
import { SavedGraphsService } from '../saved-graphs.service';

export type SavedGraphsDialogData = {
  /** Snapshots the graph on screen, or null when there is none to save (live, or nothing loaded). */
  snapshot: () => GraphSnapshot | null;
  /** Draws a saved graph on the graph, with those already open. */
  open: (id: number) => Promise<unknown>;
};

/**
 * The graphs saved in this browser: save the one on screen, open any number of them over it, or export, delete or
 * import one. Stays open, so several can be opened in a row.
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
  private service = inject(SavedGraphsService);
  private data = inject<SavedGraphsDialogData>(DIALOG_DATA);
  protected readonly field = fieldClasses;
  protected readonly table = {
    table: cx(tableClass(), tw('table-fixed')),
    nameHead: headerCellClass(),
    savedHead: cx(headerCellClass(), tw('w-40 max-[600px]:hidden')),
    sizeHead: cx(headerCellClass('md', { align: 'right' }), tw('w-21 max-[600px]:hidden')),
    actionsHead: cx(headerCellClass('md', { align: 'right' }), tw('w-56 max-[600px]:w-auto')),
    cell: cellClass(),
    wideCell: cx(cellClass(), tw('max-[600px]:hidden')),
    sizeCell: cx(cellClass(), tw('text-right tabular-nums max-[600px]:hidden'))
  };

  protected readonly graphs = this.service.saved;
  private readonly openIds = computed(() => new Set(this.service.open().map(({ id }) => id)));
  newName = signal('');
  saving = signal(false);
  nothingToSave = signal(false);
  private fileInput = viewChild<ElementRef<HTMLInputElement>>('fileInput');

  ngOnInit(): void {
    void this.attempt('Saved Graphs Unavailable', () => this.service.refresh());
  }

  protected isOpen({ id }: SavedGraphSummary): boolean {
    return this.openIds().has(id);
  }

  async onSave(): Promise<void> {
    const name = this.newName().trim();
    if (name.length === 0 || this.saving()) return;
    // Taken now, not when the dialog opened: the graph can still have been loading then
    const snapshot = this.data.snapshot();
    this.nothingToSave.set(snapshot === null);
    if (!snapshot) return;
    if (await this.whileSaving('Save Failed', () => this.service.save(name, snapshot))) {
      this.toast.add({ severity: 'success', summary: 'Graph Saved', detail: name });
      this.newName.set('');
    }
  }

  async onToggleOpen(graph: SavedGraphSummary): Promise<void> {
    if (this.isOpen(graph)) this.service.closeGraph(graph.id);
    else await this.attempt('Open Failed', () => this.data.open(graph.id));
  }

  async onExport({ id, name }: SavedGraphSummary): Promise<void> {
    await this.attempt('Export Failed', async () => {
      const filename = `${name.replace(/[\\/:*?"<>|]/g, '_').trim() || 'graph'}.argosgraph`;
      downloadAsFile(filename, await this.service.file(id), 'application/octet-stream');
    });
  }

  onDelete({ id, name }: SavedGraphSummary): void {
    this.confirm.confirm({
      message: `Delete "${name}" from this browser?`,
      header: 'Delete Saved Graph',
      acceptLabel: 'Delete',
      rejectLabel: 'Cancel',
      danger: true,
      accept: () => void this.attempt('Delete Failed', () => this.service.delete(id))
    });
  }

  onImportClick(): void {
    this.fileInput()?.nativeElement.click();
  }

  async onFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    input.value = '';
    const imported = await this.whileSaving('Import Failed', async () => {
      const saved = await this.service.importFile(file);
      if (!saved) throw new Error('Not an exported saved graph');
      return saved;
    });
    if (imported) this.toast.add({ severity: 'success', summary: 'Graph Imported', detail: imported.name });
  }

  onClose(): void {
    this.ref.close();
  }

  /** One save at a time, so that a second click or Enter doesn't save the graph twice. */
  private async whileSaving<T>(summary: string, save: () => Promise<T>): Promise<T | undefined> {
    if (this.saving()) return undefined;
    this.saving.set(true);
    try {
      return await this.attempt(summary, save);
    } finally {
      this.saving.set(false);
    }
  }

  /** Runs an action, telling the user why if it fails. */
  private async attempt<T>(summary: string, action: () => Promise<T>): Promise<T | undefined> {
    try {
      return await action();
    } catch (error) {
      this.toast.add({ severity: 'error', summary, detail: error instanceof Error ? error.message : 'Unknown error' });
      return undefined;
    }
  }

  protected formatSavedAt(ms: number): string {
    return new Date(ms).toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' });
  }

  protected formatSize(bytes: number): string {
    return bytes < 1e6 ? `${Math.ceil(bytes / 1e3)} kB` : `${(bytes / 1e6).toFixed(1)} MB`;
  }
}
