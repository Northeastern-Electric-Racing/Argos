import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, ElementRef, inject, OnInit, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { deleteSavedGraph, importSavedGraph, listSavedGraphs, saveRecordedGraph } from 'src/api/saved-graph.api';
import { urls } from 'src/api/urls';
import { UiButtonDirective } from 'src/ui/button/button.directive';
import { ConfirmService } from 'src/ui/confirm/confirm.service';
import { UiInputDirective, UiLabelDirective } from 'src/ui/field/field.directive';
import { injectFocusAfterRender } from 'src/ui/focus/focus-after-render';
import { fieldClasses } from 'src/ui/recipes/field';
import { cellClass, checkboxClass, headerCellClass, tableClass } from 'src/ui/recipes/table';
import { cx, tw } from 'src/ui/recipes/tw';
import { ToastService } from 'src/ui/toast/toast.service';
import { requestJson } from 'src/utils/api.utils';
import { RecordedGraph, SavedGraph, savedSpan } from 'src/utils/saved-graph.utils';
import { SavedOverlay } from '../saved-overlay';

export interface SavedGraphsDialogData {
  overlay: SavedOverlay;
  /** What is on the graph page to save, or null when there is nothing recorded on it (live, or nothing loaded). */
  recorded: () => RecordedGraph | null;
}

/**
 * The graphs saved on this scylla-server: tick the ones to compare, save the one on screen, export or delete one, or
 * upload an exported one. It stays open while they are ticked, so several can be opened together.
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
  private focusAfterRender = injectFocusAfterRender();
  private data = inject<SavedGraphsDialogData>(DIALOG_DATA);
  protected readonly overlay = this.data.overlay;
  protected readonly field = fieldClasses;
  protected readonly checkbox = checkboxClass;
  protected readonly table = {
    table: cx(tableClass(), tw('table-fixed')),
    showHead: cx(headerCellClass('phone', { sticky: true }), tw('w-17')),
    nameHead: headerCellClass('phone', { sticky: true }),
    sizeHead: cx(headerCellClass('phone', { align: 'right', sticky: true }), tw('w-34 max-[600px]:hidden')),
    savedHead: cx(headerCellClass('phone', { sticky: true }), tw('w-43 max-[600px]:hidden')),
    actionsHead: cx(headerCellClass('phone', { align: 'right', sticky: true }), tw('w-42 max-[600px]:w-22')),
    cell: cellClass('phone'),
    sizeCell: cx(cellClass('phone'), tw('text-right tabular-nums max-[600px]:hidden')),
    savedCell: cx(cellClass('phone'), tw('max-[600px]:hidden'))
  };

  /** Undefined until the server's first answer. */
  graphs = signal<SavedGraph[] | undefined>(undefined);
  newName = signal('');
  saving = signal(false);
  nothingToSave = signal(false);
  // Counts the list requests, so one answering after a later one can't replace its newer list
  private listRequests = 0;
  private fileInput = viewChild<ElementRef<HTMLInputElement>>('fileInput');
  private nameInput = viewChild<ElementRef<HTMLInputElement>>('nameInput');

  ngOnInit(): void {
    this.refresh();
  }

  private async refresh(): Promise<void> {
    const request = ++this.listRequests;
    const graphs = await requestJson<SavedGraph[]>(this.toast, 'Saved Graphs Unavailable', listSavedGraphs);
    if (graphs && request === this.listRequests) this.graphs.set(graphs);
  }

  onToggle(graph: SavedGraph): void {
    if (this.overlay.isOpen(graph.id)) this.overlay.close(graph.id);
    else this.overlay.open(graph);
  }

  async onSave(): Promise<void> {
    const name = this.newName().trim();
    if (name.length === 0 || this.saving()) return;
    // Asked for now, not when the dialog opened: the graph can still be loading then
    const recorded = this.data.recorded();
    this.nothingToSave.set(recorded === null);
    if (!recorded) return;
    if (await this.save('Graph Saved', () => saveRecordedGraph(name, recorded))) {
      this.newName.set('');
      // Clearing the name disables Save, which would drop its focus to <body>
      this.focusAfterRender(() => this.nameInput()?.nativeElement);
    }
  }

  onUploadClick(): void {
    this.fileInput()?.nativeElement.click();
  }

  async onFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) await this.save('Graph Uploaded', () => importSavedGraph(file));
  }

  // One save at a time: there is no upsert, so a second click or Enter while one saves would save it twice
  private async save(done: string, send: () => Promise<Response>): Promise<boolean> {
    if (this.saving()) return false;
    this.saving.set(true);
    const saved = await requestJson<SavedGraph>(this.toast, 'Save Failed', send);
    this.saving.set(false);
    if (!saved) return false;
    this.toast.add({ severity: 'success', summary: done, detail: saved.name });
    await this.refresh();
    return true;
  }

  onDelete(graph: SavedGraph): void {
    this.confirm.confirm({
      message: `Delete "${graph.name}" for everyone using this server?`,
      header: 'Delete Saved Graph',
      acceptLabel: 'Delete',
      rejectLabel: 'Cancel',
      danger: true,
      accept: async () => {
        if (!(await requestJson(this.toast, 'Delete Failed', () => deleteSavedGraph(graph.id)))) return;
        this.overlay.close(graph.id);
        await this.refresh();
        // The deleted row took the focused button with it
        this.focusAfterRender(() => this.nameInput()?.nativeElement);
      }
    });
  }

  onClose(): void {
    this.ref.close();
  }

  protected readonly exportUrl = urls.exportSavedGraph;

  protected size(graph: SavedGraph): string {
    const { startMs, endMs } = savedSpan(graph);
    const seconds = Math.round((endMs - startMs) / 1000);
    const points = graph.lines.reduce((sum, { pointCount }) => sum + pointCount, 0);
    const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(points);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} · ${compact} pts`;
  }

  protected savedAt({ savedAt }: SavedGraph): string {
    return new Date(savedAt).toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' });
  }
}
