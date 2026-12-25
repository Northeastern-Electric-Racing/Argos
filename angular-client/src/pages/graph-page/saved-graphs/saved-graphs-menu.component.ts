import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ButtonComponent } from 'src/components/argos-button/argos-button.component';
import { UiButtonDirective, UiIconButtonDirective } from 'src/ui/button/button.directive';
import { ConfirmService } from 'src/ui/confirm/confirm.service';
import { UiInputDirective, UiLabelDirective } from 'src/ui/field/field.directive';
import { injectFocusAfterRender } from 'src/ui/focus/focus-after-render';
import { UiIconComponent } from 'src/ui/icon/icon.component';
import { UiPopoverComponent } from 'src/ui/popover/popover.component';
import { fieldClasses } from 'src/ui/recipes/field';
import { UiSwitchComponent } from 'src/ui/switch/switch.component';
import { StoredGraph } from './saved-graph-db';
import { formatBytes, GraphToSave } from './saved-graph.utils';
import { SavedGraphsService } from './saved-graphs.service';

const RECORDED = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });
const COUNT = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

/**
 * The graph page's Saved Graphs button and its panel: saves the graph on screen to this browser's disk, opens saved
 * ones over the graph, and imports, exports and deletes them (#861's file, which any scylla-server's page takes too).
 */
@Component({
  selector: 'saved-graphs-menu',
  templateUrl: './saved-graphs-menu.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'inline-flex' },
  imports: [
    ButtonComponent,
    FormsModule,
    UiButtonDirective,
    UiIconButtonDirective,
    UiIconComponent,
    UiInputDirective,
    UiLabelDirective,
    UiPopoverComponent,
    UiSwitchComponent
  ]
})
export class SavedGraphsMenuComponent {
  protected readonly saved = inject(SavedGraphsService);
  private confirm = inject(ConfirmService);
  private focusAfterRender = injectFocusAfterRender();
  protected readonly field = fieldClasses;

  /** The graph on screen, or null when there is none to save: live, or nothing loaded. */
  snapshot = input.required<() => Omit<GraphToSave, 'name'> | null>();

  private popover = viewChild.required(UiPopoverComponent);
  private fileInput = viewChild<ElementRef<HTMLInputElement>>('fileInput');
  private importButton = viewChild<ElementRef<HTMLButtonElement>>('importButton');
  protected readonly name = signal('');
  protected readonly canSave = signal(false);
  protected readonly busy = signal(false);
  protected readonly total = computed(() => formatBytes(this.saved.graphs().reduce((sum, { bytes }) => sum + bytes, 0)));
  protected readonly isOpen = computed(() => {
    const ids = new Set(this.saved.open().map(({ graph }) => graph.id));
    return (id: number) => ids.has(id);
  });

  protected toggle = (event?: Event) => {
    if (event) this.popover().toggle(event);
  };

  protected onShown(): void {
    const onScreen = this.snapshot()();
    this.canSave.set(onScreen !== null);
    this.name.set(onScreen?.source ?? '');
    // Another tab may have saved or deleted some
    void this.saved.refresh();
  }

  protected async save(): Promise<void> {
    const name = this.name().trim();
    // Taken now, not when the panel opened: the graph may have loaded since
    const onScreen = this.snapshot()();
    this.canSave.set(onScreen !== null);
    if (!name || !onScreen || this.busy()) return;
    await this.whileBusy(() => this.saved.save({ ...onScreen, name }));
  }

  protected setOpen(id: number, open: boolean): void {
    if (open) void this.saved.openGraphs([id]);
    else this.saved.closeGraph(id);
  }

  protected async export(graph: StoredGraph): Promise<void> {
    const file = await this.saved.toFile(graph);
    if (!file) return;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(file);
    link.download = `${graph.name.replace(/[\\/:*?"<>|]/g, '_')}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href));
  }

  protected remove(graph: StoredGraph): void {
    this.confirm.confirm({
      header: 'Delete Saved Graph',
      message: `Delete "${graph.name}" from this browser? No other copy of it is kept, unless you exported one.`,
      acceptLabel: 'Delete',
      rejectLabel: 'Cancel',
      danger: true,
      accept: async () => {
        await this.saved.remove(graph.id);
        // Its row, whose button had the focus, is gone
        this.focusAfterRender(() => this.importButton()?.nativeElement);
      }
    });
  }

  protected pickFile(): void {
    this.fileInput()?.nativeElement.click();
  }

  protected async onFilePicked(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const files = [...(input.files ?? [])];
    input.value = '';
    await this.whileBusy(async () => {
      for (const file of files) await this.saved.saveFile(file);
    });
  }

  protected describe({ lines, points, bytes, startMs }: StoredGraph): string {
    const topics = new Set(lines.map(({ topic }) => topic)).size;
    const count = `${COUNT.format(points)} points`;
    return [RECORDED.format(startMs), `${topics} ${topics === 1 ? 'topic' : 'topics'}`, count, formatBytes(bytes)].join(
      ' · '
    );
  }

  private async whileBusy(work: () => Promise<unknown>): Promise<void> {
    this.busy.set(true);
    await work();
    this.busy.set(false);
  }
}
