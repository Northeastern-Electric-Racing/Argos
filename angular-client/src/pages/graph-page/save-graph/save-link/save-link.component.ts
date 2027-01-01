import { ChangeDetectionStrategy, Component, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { UiButtonDirective } from 'src/ui/button/button.directive';
import { UiInputDirective, UiLabelDirective } from 'src/ui/field/field.directive';
import { injectFocusAfterRender } from 'src/ui/focus/focus-after-render';
import { ToastService } from 'src/ui/toast/toast.service';
import { SaveOptionComponent } from '../save-option/save-option.component';
import type { GraphSource } from '../saved-graph.utils';
import { buildGraphLink, encodeGraphSnapshotToFit } from './graph-link.utils';

// For the graph page to open links with. Were it to import the utils itself, they would be a chunk of their own, which
// the browser only finds once this one has arrived: a second round trip before a switched-on option can be used.
export { decodeGraphSnapshot, readGraphFragment } from './graph-link.utils';

/**
 * The longest graph link copied, in characters. Slack truncates a message at 40,000; this leaves room for the rest of
 * the URL and a line of text.
 */
export const MAX_LINK_PAYLOAD = 32_000;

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

/** Saves the graph as a link that carries its data (#859). The graph page opens such links itself. */
@Component({
  selector: 'save-link',
  templateUrl: './save-link.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SaveOptionComponent, UiButtonDirective, UiInputDirective, UiLabelDirective]
})
export class SaveLinkComponent {
  graph = input.required<GraphSource>();
  private toast = inject(ToastService);
  private focusAfterRender = injectFocusAfterRender();
  private linkField = viewChild<ElementRef<HTMLInputElement>>('linkField');
  /** A link that couldn't go on the clipboard, shown in a field to copy by hand. */
  protected readonly linkToCopy = signal<string | undefined>(undefined);

  /** Downsamples, keeping each stretch's extremes, when full resolution would make the link too long to paste. */
  async copyLink(): Promise<void> {
    this.linkToCopy.set(undefined);
    const { source, series } = this.graph().toSavedGraph();
    const fitting = encodeGraphSnapshotToFit({ title: source, savedAt: Date.now(), series }, MAX_LINK_PAYLOAD);
    const copied = writeClipboard(fitting.then(({ encoded }) => buildGraphLink(location.href, encoded)));
    let fit: Awaited<typeof fitting>;
    try {
      fit = await fitting;
    } catch {
      this.toast.add({
        severity: 'error',
        summary: 'Too many lines',
        detail: "They don't fit in a link, even cut to a few points each. Hide some and copy again."
      });
      return;
    }
    const { encoded, maxPointsPerSeries } = fit;
    const size = `${encoded.length.toLocaleString()} characters`;
    const detail = maxPointsPerSeries === undefined ? size : `${size}, at most ${maxPointsPerSeries} points per line`;
    if (await copied) {
      this.toast.add({ severity: 'success', summary: 'Link copied', detail });
      return;
    }
    this.linkToCopy.set(buildGraphLink(location.href, encoded));
    this.focusAfterRender(
      () => this.linkField()?.nativeElement,
      (field) => (field as HTMLInputElement).select()
    );
    this.toast.add({ severity: 'warn', summary: "Couldn't copy the link", detail: `Copy it from the field. ${detail}` });
  }
}
