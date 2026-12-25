import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, input } from '@angular/core';
import { formatRowTime, formatTooltipDate, formatTooltipTime, seriesTitle, TOOLTIP_OFFSET } from '../graph-chart.utils';
import { type GapReading, type GapRow, nearestRows, placeReadout } from '../saved-gap.utils';

/** The readout's widest, its max-w-md (px): a graph with room for that either side of any pointer has it beside it. */
const MAX_WIDTH = 448;
/** A row's height, and everything else's at its tallest (px), for how many rows fit. */
const ROW_HEIGHT = 22;
const CHROME_HEIGHT = 128;
/** The most rows on a graph too narrow for the readout beside the pointer, where it covers the lines (phones). */
const NARROW_ROWS = 5;

const NONE = '—';

/** A number with exactly `decimals` decimals; `signed`, with a + too. */
function formatNumber(value: number, decimals: number, signed = false): string {
  return value.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    signDisplay: signed ? 'exceptZero' : 'auto'
  });
}

/** A row's values as shown: a dash where there is no data. */
function formatValues({ live, saved, gap, decimals, liveHidden, unsure }: GapRow): {
  live: string;
  saved: string;
  gap: string;
} {
  return {
    live: live === null ? (liveHidden ? 'hidden' : NONE) : formatNumber(live, decimals),
    saved: saved === null ? NONE : formatNumber(saved, decimals),
    gap: gap === null ? NONE : (unsure ? '≈ ' : '') + formatNumber(gap, decimals, true)
  };
}

const formatInterval = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

/** Where a row's saved value came from, so it can be checked, or why there is none. */
function sourceOf({ reading, live, liveHidden, inSaved, time, unsure }: GapRow): string {
  if (!reading) return inSaved ? 'The saved graph has no data at this time.' : "This topic isn't in the saved graph.";
  const { before, after } = reading;
  const samples =
    before === after
      ? 'Saved has a sample at this exact time.'
      : `Saved is read between ${formatSample(before.y)} (${formatInterval(time - before.x)} before) and ` +
        `${formatSample(after.y)} (${formatInterval(after.x - time)} after).`;
  if (unsure) return `${samples} Live is between them too, so the gap could be either way.`;
  return live === null && !liveHidden ? `No live data at this time. ${samples}` : samples;
}

const formatSample = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 4 });

/** The topic nearest the pointer in words, for screen readers. */
export function describeGap({ rows, cursor }: GapReading): string {
  const { focus } = nearestRows(rows, cursor.y, 1);
  const { live, saved, gap } = formatValues(focus);
  return `${seriesTitle(focus.key)}: live ${live}, saved ${saved}, gap ${gap}. ${sourceOf(focus)}`;
}

/**
 * The graph's hover table over a saved graph: each topic's live value, the saved line's at the same moment and the gap
 * between them, beside the pointer. Looks like the chart's own tooltip, which it stands in for.
 */
@Component({
  selector: 'gap-readout',
  templateUrl: './gap-readout.component.html',
  host: {
    class:
      'pointer-events-none absolute top-0 left-0 block max-w-md rounded-xs border border-solid border-border-strong bg-surface-1/92 px-2.5 py-2 font-sans text-sm text-fg tabular-nums max-md:max-w-full max-md:px-2 max-md:text-xs'
  },
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class GapReadoutComponent {
  private host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  reading = input.required<GapReading>();

  private nearest = computed(() => {
    const { cursor, rows, box } = this.reading();
    const beside = box.width >= 2 * (MAX_WIDTH + TOOLTIP_OFFSET);
    const limit = beside ? Math.max(1, Math.floor((box.height - CHROME_HEIGHT) / ROW_HEIGHT)) : NARROW_ROWS;
    return nearestRows(rows, cursor.y, limit);
  });
  protected date = computed(() => formatTooltipDate(this.nearest().focus.time));
  protected dateTime = computed(() => formatTooltipTime(this.nearest().focus.time, this.reading().spanMs));
  protected source = computed(() => sourceOf(this.nearest().focus));
  protected hiddenCount = computed(() => this.reading().rows.length - this.nearest().shown.length);
  protected rows = computed(() => {
    const { focus, shown } = this.nearest();
    return shown.map((row) => {
      const title = seriesTitle(row.key);
      const leaf = title.lastIndexOf('/') + 1;
      return {
        ...row,
        ...formatValues(row),
        focus: row === focus,
        path: title.slice(0, leaf),
        name: title.slice(leaf),
        time: formatRowTime(row.time, focus.time, this.reading().spanMs)
      };
    });
  });

  /** Moves the readout beside the pointer. Called once it has rendered, as its size depends on its rows. */
  place(): void {
    const { offsetWidth: width, offsetHeight: height } = this.host;
    const { cursor, box } = this.reading();
    const { x, y } = placeReadout(cursor, { width, height }, box);
    this.host.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }
}
