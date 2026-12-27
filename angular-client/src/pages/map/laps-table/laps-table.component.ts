import { ChangeDetectionStrategy, Component, ElementRef, afterRenderEffect, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { interval, map } from 'rxjs';
import Storage from 'src/services/storage.service';
import { UiIconComponent } from 'src/ui/icon/icon.component';
import { cellButtonClass } from 'src/ui/recipes/cell-button';
import { checkboxClass } from 'src/ui/recipes/table';
import { cx, tw } from 'src/ui/recipes/tw';
import { formatDeltaMs, formatMs, formatWh, lapTable } from 'src/utils/lap.utils';
import { topics } from 'src/utils/topic.utils';
import { TimedLap } from 'src/utils/types.utils';
import { ColumnDragDirective } from '../column-drag.directive';
import { FAULT_KINDS, FaultTally, lapFaults, tally } from '../lap-faults';
import { GAP_TITLE, NO_GPS_TITLE, avgKw, formatCelsius, formatKw, formatWhPerKm, whPerKm } from '../lap-measures';
import { COLUMNS, END_GAP_PX, LapColumn, OptionalColumn, PINS_PX, isOptional } from '../laps-columns';
import { MapPageService, sameJson } from '../map-page.service';

/** How often the live lap's time ticks */
const TICK_MS = 100;
/** How old the live lap's state of charge can be, as scylla's for a completed lap (its SOC_MAX_AGE_MS) */
const SOC_MAX_AGE_MS = 5_000;

// A quiet cell is dimmer, as the # and Δ best are: a value worked out from others, a "—", or no faults. A lap
// with faults leads with the worst one's sign, as its pin has.
type Cell = { text: string; title: string | null; quiet: boolean; sign?: { glyph: string; color: string } | null };
type Cells = Record<Exclude<OptionalColumn, 'delta'>, Cell>;

type LapRow = {
  startMs: number;
  number: number;
  time: string;
  delta: string;
  tone: Tone;
  live: boolean;
  // A completed lap that did has no values, and can't be ticked
  lostGps: boolean;
  // The other columns' cells, the live lap's so far
  cells: Cells;
};

/**
 * What a Δ best's color says: the best lap, or the live lap ahead of it, is green, and the live lap behind it red. A
 * completed lap that isn't the best is always slower, so it stays plain and the best stands out.
 */
type Tone = 'good' | 'bad' | 'plain';
/** The live lap's: plain with no gap to read, or one that reads ±00:00.00 */
const liveTone = (deltaMs: number | null): Tone =>
  deltaMs === null || Math.abs(deltaMs) < 10 ? 'plain' : deltaMs < 0 ? 'good' : 'bad';

/** A cell's value, or a "—" that says why on hover (`title`) where it's missing; `worked` out from others, it's quiet */
const read = (value: number | null, format: (value: number) => string, title: string | null, worked = false): Cell =>
  value === null ? { text: '—', title, quiet: true } : { text: format(value), title: null, quiet: worked };

type Measured = Pick<TimedLap, 'energyWh' | 'distanceM' | 'durationMs' | 'socEndPct' | 'maxPackTempC'>;
/** A lap's cells, read as Compare reads them: a completed lap whole, the live one so far */
const lapCells = (lap: Measured, faults: FaultTally, noSoc = "No state of charge within 5 s of the lap's end."): Cells => {
  // With its energy known, a live lap's Wh/km and Avg kW are only missing until it has a distance and time to divide by
  const gap = lap.energyWh === null ? GAP_TITLE : null;
  return {
    energy: read(lap.energyWh, formatWh, gap),
    whPerKm: read(whPerKm(lap.energyWh, lap.distanceM), formatWhPerKm, gap, true),
    avgKw: read(avgKw(lap.energyWh, lap.durationMs), formatKw, gap, true),
    socEnd: read(lap.socEndPct, (pct) => `${Math.round(pct)}%`, noSoc),
    maxPackTemp: read(lap.maxPackTempC, formatCelsius, 'No pack temperature during this lap.'),
    // The glyph and the dimmer 0 make the laps with faults stand out down the column
    faults: {
      ...read(faults.count, String, 'Only the last 100 faults are kept, and this lap may have had others.', !faults.count),
      sign: faults.worst && FAULT_KINDS[faults.worst]
    }
  };
};

const NO_GPS: Cell = { text: '—', title: NO_GPS_TITLE, quiet: true };
const LOST_GPS_CELLS: Cells = {
  energy: NO_GPS,
  whPerKm: NO_GPS,
  avgKw: NO_GPS,
  socEnd: NO_GPS,
  maxPackTemp: NO_GPS,
  faults: NO_GPS
};

// What each column sorts by, given a lap, its number and its fault count; null is a "—". Δ best orders as Time does
const sortKeys: Record<LapColumn, (lap: TimedLap, number: number, faults: number | null) => number | null> = {
  number: (_, number) => number,
  time: (lap) => lap.durationMs,
  energy: (lap) => lap.energyWh,
  delta: (lap) => lap.durationMs,
  whPerKm: (lap) => whPerKm(lap.energyWh, lap.distanceM),
  avgKw: (lap) => avgKw(lap.energyWh, lap.durationMs),
  socEnd: (lap) => lap.socEndPct,
  maxPackTemp: (lap) => lap.maxPackTempC,
  faults: (_, __, faults) => faults
};

const header = tw(
  'border-b border-solid border-border py-2 pl-1.5 text-xs font-bold tracking-[0.04em] whitespace-nowrap uppercase'
);
// The box, # and Time stay put while the other columns scroll sideways under them. A sticky cell's offset counts from
// inside the laps body's padding, where the table starts 2px in, so the box sticks there, the # past the box (34px) and
// Time past the # (42px). They're opaque to hide what scrolls under them, and the box's cell also covers the 22px to
// its left. While the table scrolls (the laps body's data-scrolls), a rule on Time's right edge shows where the other
// columns go under, which its padding keeps the times clear of.
const pinned = {
  pick: tw('sticky left-0.5 z-1 bg-panel before:absolute before:inset-y-0 before:right-full before:w-5.5 before:bg-panel'),
  number: tw('sticky left-9 z-1 bg-panel text-left'),
  time: tw('sticky left-19.5 z-1 border-r-border bg-panel pr-5.5 text-right in-data-scrolls:border-r')
};
// The other titles can be dragged to reorder their columns: the one being dragged is outlined, and the edge of the one
// it's over that it would land on is marked. After a title, the mark is outside it, clear of its last letter, where the
// next title's own mark would be
const movable = tw(
  'group/title text-right inset-ring-fg/25 data-dragged:bg-fg/12 data-dragged:inset-ring data-[drop=after]:shadow-[3px_0_var(--color-accent)] data-[drop=before]:shadow-[inset_3px_0_var(--color-accent)]'
);
// A value never wraps: the table widens and scrolls instead
const cellBase = tw('border-b border-solid border-border/40 py-2 pl-1.5 whitespace-nowrap');
// Values end at their column's right edge, under its title, so digits line up
const cell = cx(cellBase, tw('text-right'));

/**
 * The laps table, in the Laps tab: the lap being driven on top, then the run's completed laps on the selected track,
 * newest first. Each has a box that ticks it for the map and Compare, its number, its time, and the columns the Topics
 * menu shows; a title's click sorts by its column. scylla times the laps; the live lap's running time ticks here.
 */
@Component({
  selector: 'map-laps-table',
  templateUrl: './laps-table.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ColumnDragDirective, UiIconComponent],
  // As wide as the table, and at least as the body, so a table wider than the body keeps its gap from the body's right
  // edge when scrolled across
  host: { class: 'block w-max min-w-full' }
})
export default class LapsTableComponent {
  protected page = inject(MapPageService);
  private host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private storage = inject(Storage);
  private now = toSignal(interval(TICK_MS).pipe(map(() => Date.now())), { initialValue: Date.now() });

  // The battery now, which the live lap's SoC reads until the lap ends. The BMS sends it from 0 to 1
  private soc = toSignal(
    this.storage
      .get(topics.stateOfCharge())
      .pipe(map(({ values, time }) => ({ pct: parseFloat(values[0]) * 100, timeMs: Number(time) })))
  );
  /** The live lap's cells so far: like its Δ best, over its time and distance at the newest fix, so they agree */
  private liveCells = computed(() => {
    const [live, soc] = [this.page.live(), this.soc()];
    if (!live) return null;
    const socEndPct = soc && live.lastFixMs - soc.timeMs <= SOC_MAX_AGE_MS ? soc.pct : null;
    const soFar = { ...live, durationMs: live.lastFixMs - live.startMs, socEndPct };
    return lapCells(soFar, tally(lapFaults(this.page.faults(), live.startMs, Infinity)), 'No recent state of charge.');
  });

  /**
   * The live row, while there's a lap being driven: its time running, and the rest so far. Only it reads the clock, so
   * its ticks redo no other row, nor its own cells.
   */
  private live = computed((): LapRow | null => {
    const [live, cells] = [this.page.live(), this.liveCells()];
    return (
      live &&
      cells && {
        startMs: live.startMs,
        number: this.page.laps().length + 1,
        time: formatMs(this.now() - live.startedAt),
        delta: formatDeltaMs(live.deltaBestMs),
        // A paused gap grays, as the live lap's other values do
        tone: this.page.gpsStale() ? 'plain' : liveTone(live.deltaBestMs),
        live: true,
        lostGps: false,
        cells
      }
    );
  });

  /**
   * The completed laps, newest first or sorted by a column. A row moves whole, so its tick and gap go with it; a
   * "—" sorts last either way, as it has no value to place it by.
   */
  private completed = computed(() => {
    const laps = this.page.laps();
    const faults = this.faultCounts();
    const completed = lapTable(laps).map(
      ({ number, time, deltaToBest, isBest }): LapRow => ({
        startMs: laps[number - 1].startMs,
        number,
        time,
        delta: isBest ? formatMs(0) : deltaToBest,
        tone: isBest ? 'good' : 'plain',
        live: false,
        lostGps: laps[number - 1].untimed,
        cells: laps[number - 1].untimed ? LOST_GPS_CELLS : lapCells(laps[number - 1], faults[number - 1])
      })
    );
    const sort = this.page.lapSort();
    if (sort) {
      const key = (row: LapRow) =>
        row.lostGps && sort.column !== 'number'
          ? null
          : sortKeys[sort.column](laps[row.number - 1], row.number, faults[row.number - 1].count);
      const sign = sort.direction === 'ascending' ? 1 : -1;
      completed.sort((a, b) => {
        const [x, y] = [key(a), key(b)];
        return x === null || y === null ? Number(x === null) - Number(y === null) : sign * (x - y);
      });
    }
    return completed;
  });
  /** Each completed row with its tick */
  private tickedCompleted = computed(() => {
    const ticked = this.page.ticked();
    return this.completed().map((row) => ({ ...row, ticked: ticked.includes(row.startMs) }));
  });
  /** The live row, with its tick, on top of the completed ones */
  protected rows = computed(() => {
    const live = this.live();
    const completed = this.tickedCompleted();
    return live ? [{ ...live, ticked: this.page.ticked().includes(live.startMs) }, ...completed] : completed;
  });

  /**
   * The columns after the box: # and Time, then those the Topics menu shows, each with its header's classes and how the
   * laps are sorted by it, if they are. The last has no width, so it takes what's left: the default columns fill the
   * sidebar, and the table only outgrows it, to scroll, once more columns than fit are shown.
   */
  protected columns = computed(() => {
    const sort = this.page.lapSort();
    const ids: LapColumn[] = ['number', 'time', ...this.page.shownColumns()];
    return ids.map((id, index) => ({
      id,
      title: COLUMNS[id].title,
      px: index < ids.length - 1 ? COLUMNS[id].px : null,
      pinned: !isOptional(id),
      sort: sort?.column === id ? sort.direction : null,
      // The sorted column's title is brighter
      class: cx(header, isOptional(id) ? movable : pinned[id], sort?.column === id ? tw('text-fg') : tw('text-fg-muted'))
    }));
  });

  constructor() {
    // A column the Topics menu adds can land past the body's right edge, or under the pinned columns once the table is
    // scrolled across, so it scrolls into view as it renders. Only sideways, which scrollIntoView can't do: an engineer
    // reading a lap far down the list stays on it. Not on the first render, nor as a column goes.
    let shown = this.page.shownColumns();
    afterRenderEffect(() => {
      const now = this.page.shownColumns();
      const added = now.find((id) => !shown.includes(id));
      shown = now;
      const title = added && this.host.querySelector(`th[data-column="${added}"]`)?.getBoundingClientRect();
      const body = this.host.parentElement;
      if (!title || !body) return;
      const { left } = body.getBoundingClientRect();
      const past = title.right - (left + body.clientWidth - END_GAP_PX);
      body.scrollLeft += past > 0 ? past : Math.min(title.left - (left + PINS_PX), 0);
    });
  }

  /** A title's click sorts by its column ascending, then descending, then newest first again, as Grafana's tables do */
  protected sortBy(column: LapColumn) {
    const sort = this.page.lapSort();
    this.page.lapSort.set(
      sort?.column !== column
        ? { column, direction: 'ascending' }
        : sort.direction === 'ascending'
          ? { column, direction: 'descending' }
          : null
    );
  }

  /** Compare and the map show two laps at most, so with two ticked the other boxes are disabled */
  protected full = computed(() => this.page.ticked().length >= 2);
  /** With two ticked, which line on the map is each one's: the focus drawn solid, the ghost dashed */
  protected swatches = computed((): Record<number, 'focus' | 'ghost'> => {
    const [focus, ghost] = this.page.tickedLaps();
    return ghost ? { [focus.lap.startMs]: 'focus', [ghost.lap.startMs]: 'ghost' } : {};
  });

  private faultCounts = computed(
    () => this.page.laps().map((lap) => tally(lapFaults(this.page.faults(), lap.startMs, lap.endMs))),
    { equal: sameJson }
  );

  // Titles a step smaller than the rows, and faint rules between them, so the numbers lead
  protected readonly classes = {
    // Separate borders, as a collapsed one doesn't move with a pinned cell
    table: tw('w-full border-separate border-spacing-0 text-ctrl-sm text-fg tabular-nums'),
    // The titles stay put while the laps scroll under them, over the pinned cells too: at the laps body's top edge, 6px
    // up from its padding, which a sticky offset counts from. Not selectable, or dragging # or Time, which keep their
    // places, would highlight the table's text
    head: tw('sticky -top-1.5 z-2 bg-panel select-none'),
    pickHeader: cx(header, pinned.pick, tw('w-8.5')),
    // A title is a button that underlines on hover. A button resets its case and spacing, so it takes the title's back.
    // At least 24px wide, as the # alone is too narrow to hit
    sortButton: cx(cellButtonClass, tw('min-w-6 tracking-[inherit] uppercase')),
    // A title taking focus scrolls clear of the pinned columns, 6px more than PINS_PX
    scrolledSortButton: cx(cellButtonClass, tw('scroll-ml-46 tracking-[inherit] uppercase')),
    // Shows on hover, in the gap before the title, which it keeps so the title doesn't move. Taller than the
    // title, so the margins keep the line's height, and the title level with # and Time
    handle: tw('invisible -my-1 mr-0.5 cursor-grab align-[-3px] text-fg-muted group-hover/title:visible'),
    arrow: tw('ml-0.75 size-3 align-[-1px] text-xs text-fg-muted'),
    // The box, then the swatch of the lap's line on the map while two laps are ticked
    pick: cx(cellBase, pinned.pick),
    // Takes a click anywhere in its cell, as the box alone is easy to miss
    checkbox: cx(checkboxClass, tw('relative after:absolute after:-inset-2')),
    swatch: {
      focus: tw('ml-1 inline-block h-4 w-1 rounded-xs bg-fg align-middle'),
      ghost: tw('ml-1 inline-block h-4 w-1 border-l-2 border-dashed border-fg align-middle')
    },
    // A stale GPS stops most of the live lap's values at its last fix, so they gray, as Compare's do; fg-muted still
    // reads at 4.5:1
    cell: cx(cell, tw('in-data-stale:text-fg-muted')),
    // The # and a gap's "—" are dimmer than the times and energies, as a plain Δ best is
    label: cx(cell, tw('text-fg-label in-data-stale:text-fg-muted')),
    number: cx(cellBase, pinned.number, tw('text-fg-label')),
    time: cx(cellBase, pinned.time),
    lostGps: cx(cellBase, pinned.time, tw('text-warn')),
    delta: cx(
      cell,
      tw('text-fg-label in-data-stale:text-fg-muted data-[tone=bad]:text-accent-fg data-[tone=good]:text-battery-high')
    ),
    liveDot: tw('ml-1 inline-block size-1.5 rounded-full bg-accent align-middle')
  };
}
