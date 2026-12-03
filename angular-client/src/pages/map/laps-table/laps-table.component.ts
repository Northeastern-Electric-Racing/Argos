import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { cx, tw } from 'src/ui/recipes/tw';
import { formatMs, formatWh, lapTable } from 'src/utils/lap-timer.types';
import { MapPageService } from '../map-page.service';

const header = tw(
  'border-b border-solid border-border py-2 pl-1.5 text-xs font-bold tracking-[0.04em] whitespace-nowrap uppercase'
);
const cellBase = tw('border-b border-solid border-border/40 py-2 pl-1.5 whitespace-nowrap');
// Values end at their column's right edge, under its title, so digits line up
const cell = cx(cellBase, tw('text-right'));

/**
 * The laps table, in the Laps tab: the run's laps on the selected track, newest first, each with its number, its
 * time, the energy it used and its gap to the best lap.
 */
@Component({
  selector: 'map-laps-table',
  templateUrl: './laps-table.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' }
})
export default class LapsTableComponent {
  protected page = inject(MapPageService);

  protected rows = computed(() => {
    const laps = this.page.laps();
    return lapTable(laps).map(({ number, time, deltaToBest, isBest }) => {
      const { startMs, energyWh } = laps[number - 1];
      return {
        startMs,
        number,
        time,
        energy: energyWh === null ? null : formatWh(energyWh),
        delta: isBest ? formatMs(0) : deltaToBest,
        isBest
      };
    });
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
    cell,
    number: cx(cellBase, tw('text-fg-label')),
    // Dimmer than the times and energies: a gap's "—", and each Δ best but the best lap's, which stands out in green
    label: cx(cell, tw('text-fg-label')),
    best: cx(cell, tw('text-battery-high'))
  };
}
