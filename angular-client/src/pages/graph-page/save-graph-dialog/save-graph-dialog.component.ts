import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { saveGraph } from 'src/api/saved-graph.api';
import { FLAGS, Flag, FlagService } from 'src/services/flag.service';
import { UiButtonDirective } from 'src/ui/button/button.directive';
import { UiInputDirective } from 'src/ui/field/field.directive';
import { injectFocusAfterRender } from 'src/ui/focus/focus-after-render';
import { UiSwitchComponent } from 'src/ui/switch/switch.component';
import { ToastService } from 'src/ui/toast/toast.service';
import { downloadAsFile } from 'src/utils/file.utils';
import {
  embedInPng,
  encodeGraph,
  encodeGraphToFit,
  graphFileName,
  graphLink,
  SavedGraph,
  toSavedJson
} from 'src/utils/saved-graph.utils';

/** Both are called when an option saves: live data moves on while the dialog is open. */
export interface SaveGraphDialogData {
  graph: () => SavedGraph;
  image: () => HTMLCanvasElement;
}

/** The ways to save a graph, in the order listed. */
const SAVE_FLAGS: Flag[] = ['save-graph-link', 'save-graph-file', 'save-graph-server', 'save-graph-image'];

/** The longest graph in a link, in characters. Slack cuts a message at 40,000; this leaves room for a line of text. */
const MAX_LINK = 32_000;

/** Every way to save the graph on screen, each behind its own flag, which the user switches in this same list. */
@Component({
  selector: 'save-graph-dialog',
  templateUrl: './save-graph-dialog.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, UiButtonDirective, UiInputDirective, UiSwitchComponent]
})
export class SaveGraphDialogComponent {
  private data = inject<SaveGraphDialogData>(DIALOG_DATA);
  private toast = inject(ToastService);
  private focusAfterRender = injectFocusAfterRender();
  private linkField = viewChild<ElementRef<HTMLInputElement>>('linkField');
  private nameField = viewChild<ElementRef<HTMLInputElement>>('nameField');
  protected ref = inject(DialogRef);
  protected flags = inject(FlagService);
  protected readonly FLAGS = FLAGS;

  /** Lists every option with its switch, rather than those that are on with their buttons. */
  protected choosing = signal(false);
  private on = computed(() => SAVE_FLAGS.filter(this.flags.isOn));
  protected listed = computed(() => (this.choosing() ? SAVE_FLAGS : this.on()));
  protected chooseLabel = computed(() => {
    const off = SAVE_FLAGS.length - this.on().length;
    if (this.choosing()) return 'Done';
    return off === 0 ? 'Choose options' : `Choose options (${off} off)`;
  });

  /** A link that couldn't go on the clipboard, shown to copy by hand. */
  protected link = signal<string | undefined>(undefined);
  protected name = signal('');
  protected saving = signal(false);

  protected async copyLink(): Promise<void> {
    const graph = this.takeGraph();
    if (!graph) return;
    const fitted = encodeGraphToFit(graph, MAX_LINK);
    const copied = writeClipboard(fitted.then(({ encoded }) => graphLink(location.href, encoded)));
    try {
      const { encoded, cutTo } = await fitted;
      const detail = cutTo ? `Cut to at most ${cutTo} points a line, to fit in a message.` : undefined;
      if (await copied) {
        this.toast.add({ severity: 'success', summary: 'Link copied', detail });
        return;
      }
      this.link.set(graphLink(location.href, encoded));
      this.focusAfterRender(
        () => this.linkField()?.nativeElement,
        (field) => (field as HTMLInputElement).select()
      );
      this.toast.add({ severity: 'warn', summary: "Couldn't copy the link", detail: 'Copy it from the field instead.' });
    } catch {
      this.toast.add({
        severity: 'error',
        summary: 'Too many lines',
        detail: 'They do not fit in a link, even cut to a few points each. Hide some and copy again.'
      });
    }
  }

  protected saveFile(): void {
    const graph = this.takeGraph();
    if (graph) downloadAsFile(graphFileName('json'), JSON.stringify(toSavedJson(graph)), 'application/json');
  }

  protected async savePicture(): Promise<void> {
    const graph = this.takeGraph();
    if (!graph) return;
    const png = await new Promise<Blob | null>((resolve) => this.data.image().toBlob(resolve));
    if (!png) return;
    const picture = embedInPng(new Uint8Array(await png.arrayBuffer()), await encodeGraph(graph));
    downloadAsFile(graphFileName('png'), picture, 'image/png');
  }

  protected async saveToServer(): Promise<void> {
    const name = this.name().trim();
    if (name === '' || this.saving()) return;
    const graph = this.takeGraph();
    if (!graph) return;
    this.saving.set(true);
    try {
      const response = await saveGraph(name, toSavedJson(graph));
      if (!response.ok) throw new Error((await response.text()) || `scylla-server answered ${response.status}`);
      this.toast.add({ severity: 'success', summary: 'Graph saved', detail: name });
      this.name.set('');
    } catch (error) {
      this.toast.add({ severity: 'error', summary: 'Graph not saved', detail: (error as Error).message });
    }
    this.saving.set(false);
    // Save was disabled while saving, which drops its focus
    this.focusAfterRender(() => this.nameField()?.nativeElement);
  }

  private takeGraph(): SavedGraph | undefined {
    const graph = this.data.graph();
    if (graph.lines.length > 0) return graph;
    this.toast.add({ severity: 'warn', summary: 'Nothing to save', detail: 'Every line is hidden from the legend.' });
    return undefined;
  }
}

/**
 * Puts text on the clipboard; false where the page has none (plain HTTP, as the car's router serves Argos) or the
 * browser refuses. It takes a promise so the write starts within the click: Safari refuses one started after an await.
 */
async function writeClipboard(text: Promise<string>): Promise<boolean> {
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text })]);
    return true;
  } catch {
    return false;
  }
}
