import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { interval, map } from 'rxjs';
import { cx, tw } from 'src/ui/recipes/tw';
import { formatDeltaMs, formatMs, formatWh, lapTable } from 'src/utils/lap-timer.types';
import { MapPageService } from '../map-page.service';

/** How often the live lap's time ticks, as the Lap Timer page's does */
const TICK_MS = 100;

type LapRow = {
  startMs: number;
  number: number;
  time: string;
  // The live lap's so far; null for a gap in its data
  energy: string | null;
  delta: string;
  tone: Tone;
  live: boolean;
};

/**
 * What a Δ best's color says: the best lap, or the live lap ahead of it, is green, and the live lap behind it red. A
 * completed lap that isn't the best is always slower, so it stays plain and the best stands out.
 */
type Tone = 'good' | 'bad' | 'plain';
/** The live lap's: plain with no gap to read, or one that reads ±00:00.00 */
const liveTone = (deltaMs: number | null): Tone =>
  deltaMs === null || Math.abs(deltaMs) < 10 ? 'plain' : deltaMs < 0 ? 'good' : 'bad';

const energyText = (energyWh: number | null) => (energyWh === null ? null : formatWh(energyWh));

const header = tw(
  'border-b border-solid border-border py-2 pl-1.5 text-xs font-bold tracking-[0.04em] whitespace-nowrap uppercase'
);
const cellBase = tw('border-b border-solid border-border/40 py-2 pl-1.5 whitespace-nowrap');
// Values end at their column's right edge, under its title, so digits line up
const cell = cx(cellBase, tw('text-right'));

/**
 * The laps table, in the Laps tab: the lap being driven on top, then the run's completed laps on the selected track,
 * newest first. Each has its number, its time, the energy it used and its gap to the best lap. scylla times the laps;
 * the live lap's running time ticks here.
 */
@Component({
  selector: 'map-laps-table',
  templateUrl: './laps-table.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' }
})
export default class LapsTableComponent {
  protected page = inject(MapPageService);
  private now = toSignal(interval(TICK_MS).pipe(map(() => Date.now())), { initialValue: Date.now() });

  /** The live row, while there's a lap being driven: its time running, and the rest so far */
  private live = computed((): LapRow | null => {
    const live = this.page.live();
    return (
      live && {
        startMs: live.startMs,
        number: this.page.laps().length + 1,
        time: formatMs(this.now() - live.startedAt),
        energy: energyText(live.energyWh),
        delta: formatDeltaMs(live.deltaBestMs),
        // A paused gap grays, as the live lap's other values do
        tone: this.page.gpsStale() ? 'plain' : liveTone(live.deltaBestMs),
        live: true
      }
    );
  });
  /** The completed laps, newest first. Apart from the live row, so that its ticks redo no other row */
  private completed = computed(() => {
    const laps = this.page.laps();
    return lapTable(laps).map(
      ({ number, time, deltaToBest, isBest }): LapRow => ({
        startMs: laps[number - 1].startMs,
        number,
        time,
        energy: energyText(laps[number - 1].energyWh),
        delta: isBest ? formatMs(0) : deltaToBest,
        tone: isBest ? 'good' : 'plain',
        live: false
      })
    );
  });
  /** The live row, on top of the completed ones */
  protected rows = computed(() => {
    const live = this.live();
    return live ? [live, ...this.completed()] : this.completed();
  });

  /** Why a lap's energy reads "—", on hover */
  protected readonly gapTitle = 'No energy data for part of this lap.';

  // Titles a step smaller than the rows, and faint rules between them, so the numbers lead
  protected readonly classes = {
    // Separate borders, as a collapsed one doesn't move with the titles
    table: tw('w-full border-separate border-spacing-0 text-ctrl-sm text-fg tabular-nums'),
    // The titles stay put while the laps scroll under them: at the laps body's top edge, 6px up from its padding, which
    // a sticky offset counts from
    head: tw('sticky -top-1.5 bg-panel text-fg-muted'),
    numberHeader: cx(header, tw('text-left')),
    header: cx(header, tw('text-right')),
    // A stale GPS stops most of the live lap's values at its last fix, so they gray; fg-muted still reads at 4.5:1
    cell: cx(cell, tw('in-data-stale:text-fg-muted')),
    // The # and a gap's "—" are dimmer than the times and energies, as a plain Δ best is
    label: cx(cell, tw('text-fg-label in-data-stale:text-fg-muted')),
    number: cx(cellBase, tw('text-fg-label')),
    time: cell,
    delta: cx(
      cell,
      tw('text-fg-label in-data-stale:text-fg-muted data-[tone=bad]:text-accent-fg data-[tone=good]:text-battery-high')
    ),
    liveDot: tw('ml-1 inline-block size-1.5 rounded-full bg-accent align-middle')
  };
}
