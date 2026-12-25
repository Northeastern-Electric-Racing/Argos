import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, Signal, signal, viewChild } from '@angular/core';
import { FeatureFlag, FeatureFlagService } from 'src/services/feature-flag.service';
import { UiButtonDirective } from 'src/ui/button/button.directive';
import { UiInputDirective, UiLabelDirective } from 'src/ui/field/field.directive';
import { injectFocusAfterRender } from 'src/ui/focus/focus-after-render';
import { UiIconComponent } from 'src/ui/icon/icon.component';
import { UiSwitchComponent } from 'src/ui/switch/switch.component';
import { ToastService } from 'src/ui/toast/toast.service';
import {
  buildGraphLink,
  decodeGraphSnapshot,
  encodeGraphSnapshotToFit,
  fromWire,
  GraphSnapshot
} from 'src/utils/graph-snapshot.utils';
import { readEmbeddedGraph } from '../graph/graph-image.utils';
import { ServerGraphsComponent } from './server-graphs.component';

/** The graph on screen, as the dialog saves it. */
export interface GraphToSave {
  hasData: Signal<boolean>;
  snapshot: () => GraphSnapshot;
  saveFile: () => void;
  savePng: () => void;
}

/** The ways to save, each shown while its flag is on. */
const OPTIONS: { flag: FeatureFlag; icon: string; name: string; detail: string }[] = [
  { flag: 'save-graph-link', icon: 'link', name: 'Link', detail: 'Send it to anyone who can open Argos.' },
  { flag: 'save-graph-file', icon: 'description', name: 'File', detail: 'Every point, to keep and open here again.' },
  { flag: 'save-graph-png', icon: 'image', name: 'PNG', detail: 'A picture that also opens here as a graph.' },
  { flag: 'save-graph-server', icon: 'dns', name: 'Argos server', detail: 'For everyone who uses this server.' }
];

/**
 * The longest graph link copied, in characters. Slack truncates a message at 40,000; this leaves room for the rest of
 * the URL and a line of text.
 */
const MAX_LINK_PAYLOAD = 32_000;

/** Saves the graph on screen, or opens a saved one: closes with the graph to open. */
@Component({
  selector: 'save-graph-dialog',
  templateUrl: './save-graph-dialog.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ServerGraphsComponent, UiButtonDirective, UiIconComponent, UiInputDirective, UiLabelDirective, UiSwitchComponent]
})
export class SaveGraphDialogComponent {
  protected flags = inject(FeatureFlagService);
  protected graph = inject<GraphToSave>(DIALOG_DATA);
  private ref = inject<DialogRef<GraphSnapshot>>(DialogRef);
  private toast = inject(ToastService);
  private focusAfterRender = injectFocusAfterRender();
  private fileInput = viewChild.required<ElementRef<HTMLInputElement>>('fileInput');
  private linkField = viewChild<ElementRef<HTMLInputElement>>('linkField');

  /** While choosing, every option stays in place with a switch, on or off. */
  protected readonly choosing = signal(false);
  private readonly on = computed(() => OPTIONS.filter(({ flag }) => this.flags.isOn(flag)));
  protected readonly shown = computed(() => (this.choosing() ? OPTIONS : this.on()));
  protected readonly offCount = computed(() => OPTIONS.length - this.on().length);
  /** A link Copy Link couldn't put on the clipboard, shown in a field to copy by hand. */
  protected readonly linkToCopy = signal<string | undefined>(undefined);

  protected async copyLink(): Promise<void> {
    this.linkToCopy.set(undefined);
    const link = encodeGraphSnapshotToFit(this.graph.snapshot(), MAX_LINK_PAYLOAD).then(
      ({ encoded, maxPointsPerSeries }) => ({
        url: buildGraphLink(location.href, encoded),
        detail:
          maxPointsPerSeries === undefined ? 'Every point is in it' : `Thinned to ${maxPointsPerSeries} points per line`
      })
    );
    const copied = writeClipboard(link.then(({ url }) => url));
    try {
      const { url, detail } = await link;
      if (await copied) {
        this.toast.add({ severity: 'success', summary: 'Link Copied', detail });
        return;
      }
      this.linkToCopy.set(url);
      this.focusAfterRender(
        () => this.linkField()?.nativeElement,
        (field) => (field as HTMLInputElement).select()
      );
    } catch {
      this.toast.add({ severity: 'error', summary: 'Too Many Lines', detail: 'Hide some from the legend and copy again' });
    }
  }

  /** Asks for a saved graph's file; `accept` is the kind the option saves. */
  protected pickFile(accept: string): void {
    const input = this.fileInput().nativeElement;
    input.accept = accept;
    input.click();
  }

  protected async onFilePicked(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      this.open(await readGraphFile(file));
    } catch {
      this.toast.add({ severity: 'error', summary: 'Cannot Open Graph', detail: `${file.name} holds no Argos graph` });
    }
    input.value = ''; // so picking the same file again is a change
  }

  protected open(graph: GraphSnapshot): void {
    this.ref.close(graph);
  }
}

async function readGraphFile(file: File): Promise<GraphSnapshot> {
  if (!file.name.toLowerCase().endsWith('.png')) return fromWire(JSON.parse(await file.text()));
  return decodeGraphSnapshot(readEmbeddedGraph(new Uint8Array(await file.arrayBuffer())) ?? '');
}

/**
 * Puts text on the clipboard, false where the page has none (plain HTTP, as the car's router serves Argos) or the
 * browser refuses. The text goes in as a promise, so the write starts within the click: Safari refuses a write
 * started after an await.
 */
async function writeClipboard(text: Promise<string>): Promise<boolean> {
  try {
    await navigator.clipboard.write([
      new ClipboardItem({ 'text/plain': text.then((t) => new Blob([t], { type: 'text/plain' })) })
    ]);
    return true;
  } catch {
    return false;
  }
}
