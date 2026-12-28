import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { tableClass } from 'src/ui/recipes/table';
import { cx, tw } from 'src/ui/recipes/tw';
import { formatDeltaMs, formatMs, formatWh, signed } from 'src/utils/lap-timer.types';
import { lapFaults } from '../lap-faults';
import LapLabelComponent from '../lap-label/lap-label.component';
import { GAP_TITLE, avgKw, formatCelsius, formatKw, formatWhPerKm, whPerKm } from '../lap-measures';
import { MapPageService, TickedLap, untimed } from '../map-page.service';

/** A lap's six measures, in the order of ROWS */
type Measures = (number | null)[];
type Cell = { text: string; title: string | null };

// Energy's place in ROWS and in a lap's Measures
const ENERGY = 1;
// The GPS dropped out in the live lap: its distance is a guess, so there's no same point on the past lap to read
const NO_GPS: Cell = { text: '—', title: 'No GPS for part of this lap.' };
// The past lap's samples are still loading, or couldn't be
const NOT_LOADED: Cell = { text: '—', title: "The past lap hasn't loaded yet." };

/** Each row's name, how its values and differences read, and whether it comes from energy, whose data can have a gap */
const ROWS = [
  { name: 'Time', format: formatMs, delta: formatDeltaMs, fromEnergy: false },
  { name: 'Energy', format: formatWh, delta: signed(1, ' Wh'), fromEnergy: true },
  { name: 'Wh/km', format: formatWhPerKm, delta: signed(0, ''), fromEnergy: true },
  { name: 'Avg power', format: formatKw, delta: signed(1, ' kW'), fromEnergy: true },
  { name: 'Max pack °C', format: formatCelsius, delta: signed(1, '°'), fromEnergy: false },
  { name: 'Faults', format: String, delta: signed(0, ''), fromEnergy: false }
];

/** A lap's measures over `timeMs` and `distanceM`, with `energyWh` used: Wh/km over its distance, power over its time */
const measures = (
  timeMs: number,
  energyWh: number | null,
  distanceM: number,
  maxPackTempC: number | null,
  faults: number | null
) => [timeMs, energyWh, whPerKm(energyWh, distanceM), avgKw(energyWh, timeMs), maxPackTempC, faults];

/**
 * Compare, in the Laps tab: the two ticked laps side by side, the focus (the newer) then the ghost, and the focus less
 * the ghost, for six measures. Two completed laps compare whole. The live lap compares so far, with the past lap up to
 * the same distance from the start line, and as it completes the two compare whole. Ticking laps in the laps table is
 * the only way in: with fewer than two ticked, the header line asks for them and the values stay blank. Every row keeps
 * its height either way, so the laps under Compare don't move.
 */
@Component({
  selector: 'map-compare',
  templateUrl: './compare.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LapLabelComponent],
  host: { class: 'block' }
})
export default class CompareComponent {
  private page = inject(MapPageService);

  protected comparison = computed(() => {
    const [focus, ghost] = this.page.tickedLaps();
    if (!ghost)
      return {
        header: focus ? 'Tick a lap to compare.' : 'Tick two laps to compare.',
        laps: null,
        stale: false,
        rows: ROWS.map(({ name }) => ({ name, cells: null }))
      };
    // Only the focus, the newer, can be live: how far it is now is how far into the ghost to read
    const pointM = focus.live ? focus.lap.distanceM : null;
    const focusMeasures = this.whole(focus);
    // Whole too once the live lap has gone further than it did
    const ghostMeasures = pointM === null || pointM >= ghost.lap.distanceM ? this.whole(ghost) : this.upTo(ghost, pointM);
    return {
      header:
        pointM === null
          ? 'Whole lap'
          : `To ${(pointM / 1000).toFixed(2)} km · ${Math.round(Math.min(1, pointM / ghost.lap.distanceM) * 100)}%`,
      laps: { focus, ghost },
      // The live lap's values and every Δ stop with the GPS, so they gray, as the live row's Δ best does
      stale: focus.live && this.page.gpsStale(),
      rows: ROWS.map(({ name, format, delta, fromEnergy }, index) => {
        // A gap in the lap's energy reads "—", explained on hover. Wh/km and Avg power also read "—" with no distance
        // or time yet to divide by, on the live lap's first update, which isn't a gap.
        const cell = (measures: Measures): Cell => ({
          text: measures[index] === null ? '—' : format(measures[index]),
          title: measures[index] === null && fromEnergy && measures[ENERGY] === null ? GAP_TITLE : null
        });
        if (untimed(focus)) return { name, cells: [cell(focusMeasures), NO_GPS, NO_GPS] };
        if (!ghostMeasures) return { name, cells: [cell(focusMeasures), NOT_LOADED, NOT_LOADED] };
        const [value, other] = [focusMeasures[index], ghostMeasures[index]];
        const difference = value === null || other === null ? '—' : delta(value - other);
        return { name, cells: [cell(focusMeasures), cell(ghostMeasures), { text: difference, title: null }] };
      })
    };
  });

  protected readonly classes = {
    table: cx(tableClass('sm'), tw('tabular-nums')),
    // Every row is 26px: the header line muted and unruled, a faint rule under each measure
    header: tw('h-6.5 p-0 text-left text-xs font-bold whitespace-nowrap text-fg-muted'),
    // Fixed columns, so values that change don't move them, and wide enough that a Time Δ such as "+00:00.11" keeps
    // clear of the past lap's time
    lapHeader: tw('h-6.5 w-16.5 p-0 text-right text-xs font-medium whitespace-nowrap text-fg-label'),
    deltaHeader: tw('h-6.5 w-20 p-0 text-right text-xs font-medium whitespace-nowrap text-fg-label'),
    name: tw('h-6.5 border-b border-solid border-border/40 p-0 text-left font-normal text-fg-label'),
    value: tw('h-6.5 border-b border-solid border-border/40 p-0 text-right whitespace-nowrap data-stale:text-fg-muted'),
    // The Δ is what's glanced at, so it's bolder. It has no color for better or worse, which only the lap's time settles:
    // more power or energy may be what made it faster.
    delta: tw(
      'h-6.5 border-b border-solid border-border/40 p-0 text-right font-semibold whitespace-nowrap data-stale:text-fg-muted'
    )
  };

  /** A lap from its start to its end, or the live lap to its latest fix, with the faults that began in it */
  private whole({ live, lap }: TickedLap): Measures {
    // The live lap's time stops at its latest fix, where the laps table's keeps running: its distance stops there too,
    // so only there is the Δ to the past lap at the same distance true.
    const [timeMs, endMs] = live ? [lap.lastFixMs - lap.startMs, Infinity] : [lap.durationMs, lap.endMs];
    const faults = lapFaults(this.page.faults(), lap.startMs, endMs)?.length ?? null;
    return measures(timeMs, lap.energyWh, lap.distanceM, lap.maxPackTempC, faults);
  }

  /**
   * A completed lap up to `pointM` along it, read from its profile: its time and energy between the samples either side
   * (past the last, toward the lap's end), its hottest pack temperature sampled by then, and the faults that began
   * before then. scylla reads the best lap the same way for the live lap's Δ best, so the two agree. Null until the
   * profile has loaded.
   */
  private upTo(ticked: TickedLap, pointM: number): Measures | null {
    if (ticked.live || !ticked.detail) return null;
    const { lap } = ticked;
    const { stepM, elapsedMs, energyWh, packTempC } = ticked.detail.profile;
    const index = Math.min(Math.floor(pointM / stepM), elapsedMs.length - 1);
    const last = index === elapsedMs.length - 1;
    const fromM = index * stepM;
    const toM = last ? lap.distanceM : fromM + stepM;
    const lerp = (from: number, to: number) => from + ((pointM - fromM) / (toM - fromM)) * (to - from);
    const timeMs = lerp(elapsedMs[index], last ? lap.durationMs : elapsedMs[index + 1]);
    const [energyFrom, energyTo] = [energyWh[index], last ? lap.energyWh : energyWh[index + 1]];
    const energy = energyFrom === null || energyTo === null ? null : lerp(energyFrom, energyTo);
    const temps = packTempC.slice(0, index + 1).filter((celsius) => celsius !== null);
    const faults = lapFaults(this.page.faults(), lap.startMs, lap.startMs + timeMs)?.length ?? null;
    return measures(timeMs, energy, pointM, temps.length ? Math.max(...temps) : null, faults);
  }
}
