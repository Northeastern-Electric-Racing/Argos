import {
  DestroyRef,
  Injectable,
  InjectionToken,
  Signal,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  untracked
} from '@angular/core';
import { takeUntilDestroyed, toObservable, toSignal } from '@angular/core/rxjs-interop';
import { LngLatBounds, Map as MapLibreMap, VectorTileSource } from 'maplibre-gl';
import {
  EMPTY,
  combineLatest,
  defaultIfEmpty,
  distinctUntilChanged,
  filter,
  first,
  from,
  fromEvent,
  interval,
  map,
  merge,
  startWith,
  switchMap,
  tap
} from 'rxjs';
import { getLap } from 'src/api/lap.api';
import { getTrace } from 'src/api/trace.api';
import { addTrack, deleteTrack, editTrackLine } from 'src/api/track.api';
import { FaultService } from 'src/services/fault.service';
import Storage from 'src/services/storage.service';
import { ConfirmService } from 'src/ui/confirm/confirm.service';
import { ToastService } from 'src/ui/toast/toast.service';
import {
  LineSpec,
  continues,
  fixAt,
  isJump,
  lastDriven,
  linePoints,
  plausible,
  pointOnLines,
  sameLines,
  toFix,
  traceBetween
} from 'src/utils/map.utils';
import { topics } from 'src/utils/topic.utils';
import { Coordinate, Fix, LapDetail, LiveLap, RunLaps, TimedLap, TimingLine, Track } from 'src/utils/types.utils';
import { colorScale } from './color-by';
import { LapColumn, OptionalColumn, SIDEBAR_PX, widthFor, withMoved } from './laps-columns';
import { loadView, saveView } from './saved-view';

// Framed below the map key, which lies over the map's top, and by enough that a fault pin on the lap's top edge clears it
// too
const FIT_PADDING = { top: 150, right: 60, bottom: 60, left: 60 };
// As close as the map frames a car that has stood still, or a track's lines, a few meters long: about 450 m across, so
// that the course around shows where they are
const MAX_FIT_ZOOM = 17;
// How far the map zooms out at least each time the car leaves it, so that a first lap, longer with every fix, doesn't
// move it every second or two
const REFIT_ZOOM_STEP = 0.5;
// How far down the map its key reaches. A car driving above that is behind it
const KEY_FOOT_PX = 110;
// The least the map keeps as the sidebar widens
const MIN_MAP_PX = 360;
// How much of the trace is drawn while no lap is ticked: a whole lap of a course and the drive back from it. All of a
// long run's laps would pile up into a wide band.
const RECENT_TRACE_M = 1_500;
// Fixes come 10 times a second, so any further apart than this have some missing between them
const MISSED_FIXES_MS = 250;
// scylla times no longer lap, so once GPS is gone the live lap hides past this. It sends the trace this far back, so it
// always holds the whole of the live lap.
const MAX_LAP_MS = 10 * 60_000;
// GPS gone this long is a dropout to scylla too, which leaves the lap untimed if the car also moved over 10 m
// (DROPOUT_MS). The map turns stale at about that point, not exactly, as it counts from when a fix reached the browser.
const GPS_STALE_MS = 2_000;
// How often the time since the last fix is measured, so how late GPS can turn stale
const GPS_TICK_MS = 250;
// What a lap reads as without. The client and scylla update separately, and an older scylla sends only each lap's times,
// and no live laps.
const NOT_SENT = { energyWh: null, distanceM: 0, maxPackTempC: null };
const NOT_SENT_COMPLETED = { socEndPct: null };
const NOT_SENT_LIVE = {
  brakingPoints: [],
  profile: { stepM: 10, elapsedMs: [], energyWh: [], packTempC: [], speedKmh: [], hvPowerKw: [] }
};

export type Cursor = { point: Coordinate; fix: Fix | null };
type ContextMenu = { point: Coordinate; x: number; y: number };
type SidebarTab = 'track' | 'laps';
/** A lap being driven, with when it began on the browser's clock, which its running time counts from */
type ShownLiveLap = LiveLap & { startedAt: number };
type ShownRunLaps = Omit<RunLaps, 'live'> & { live: Record<number, ShownLiveLap> };
type Tickable = {
  runId: number | undefined;
  trackId: number | null;
  live: number | null;
  // The live lap, or, from a finish crossing to the next start (accel, autocross), the lap that just ended
  lastLive: number | null;
  laps: number[];
};
/** The laps table's order, by a column title; the directions are aria-sort's */
type LapSort = { column: LapColumn; direction: 'ascending' | 'descending' };
/** What the focus lap's line is colored by, as View options' Color by picks */
export type ColorBy = 'off' | 'speed' | 'hv';
/**
 * A ticked lap, numbered as the Laps table numbers it: a completed lap, with its detail once that has loaded, or the lap
 * being driven so far, which comes with its own
 */
export type TickedLap = { number: number } & (
  | { live: false; lap: TimedLap; detail: LapDetail | null }
  | { live: true; lap: LiveLap; detail: LiveLap }
);
/** Whether it's the live lap with a GPS gap: its distance is then a guess, so it matches no point on another lap */
export const untimed = (ticked: TickedLap) => ticked.live && ticked.lap.untimed;

// Off the map, or behind its key
const outOfSight = (map: MapLibreMap, point: Coordinate) =>
  !map.getBounds().contains(point) || map.project(point).y < KEY_FOOT_PX;

export const sameJson = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/**
 * The ticks, the sort and the live laps' starts as the page was last left, for coming back to it, as from a fault's link
 * to the Faults page. In memory only: they're about one run's laps.
 */
const LEFT = new InjectionToken<{
  ticks?: { source: Tickable; value: number[] };
  sort?: LapSort | null;
  // With GPS gone, its newest fix no longer says how long the live lap has run
  liveStarts?: Map<number, number>;
}>('LEFT', { providedIn: 'root', factory: () => ({}) });

/**
 * The map page's state, shared by the sidebar's panels and what the map draws: the run and its trace, the tracks, the
 * selected one's laps, which of them are ticked, the line being placed, and the writes to scylla (the backend), one at
 * a time. The parts only meet here: ticking a lap in the laps table changes `ticked`, and the lines on the map, Compare
 * and the map key follow it. MapComponent provides it, so each map page has its own.
 *
 * scylla resends the tracks, live laps and faults every second, and the completed laps when one changes. What's worked
 * out from them is compared with the last, so an unchanged copy redraws nothing. A completed lap's path and samples are
 * most of its size, so they're loaded only once it's ticked.
 *
 * The page's terms: a fix is one GPS reading, and the trace is the run's fixes of the last 10 minutes, in order. The live
 * lap is the one being driven; a lap the GPS dropped out in is untimed. A lap's Δ best is its time less the best lap's.
 * Of two ticked laps, the focus is the newer, drawn solid on the map, and the ghost the older, drawn dashed; a lap
 * ticked alone is the focus.
 */
@Injectable()
export class MapPageService {
  private storage = inject(Storage);
  private toastService = inject(ToastService);
  private confirmService = inject(ConfirmService);
  // As the engineer last left the page, in this browser
  private saved = loadView();
  private left = inject(LEFT);
  readonly map = signal<MapLibreMap | undefined>(undefined);
  readonly faults = toSignal(inject(FaultService).getFaults(), { initialValue: [] });
  private traceFixes = signal<Fix[]>([]);
  readonly trace = this.traceFixes.asReadonly();
  /** The end of the trace, as drawn while no lap is ticked */
  readonly recentTrace = computed(() => lastDriven(this.trace(), RECENT_TRACE_M));
  // Live view refits to the trace until the user pans or zooms.
  private followCar = true;

  // A dropped socket clears the current run; keep this Run's trace and the engineer's view until another Run starts.
  runId = toSignal(this.storage.getCurrentRunId().pipe(filter((runId) => runId !== undefined)));
  tracks = toSignal(this.storage.getTracks(), { requireSync: true, equal: sameJson });
  selectedTrackId = signal(this.saved.trackId);
  /**
   * Whether the saved track is still to come: scylla sends the tracks up to a second after the page opens. It sends the
   * laps right after them, so once those have come, no tracks means there are none.
   */
  readonly trackLoading = computed(() => this.selectedTrackId() !== null && this.tracks().length === 0 && !this.liveLaps());
  selectedTrack = computed(() => this.tracks().find((track) => track.id === this.selectedTrackId()) ?? null);
  // When each live lap began on the browser's clock, by its start: see showLive
  private liveStarts = this.left.liveStarts ?? new Map<number, number>();
  private liveLaps = toSignal(this.storage.getLiveLaps().pipe(map((runLaps) => runLaps && this.showLive(runLaps))), {
    requireSync: true
  });
  // The completed laps as scylla last sent them, a new copy only when it does
  private sentLaps = toSignal(this.storage.getLiveLaps().pipe(map((runLaps) => runLaps?.laps)));
  // scylla's laps on the current run, once it has sent them
  private runLaps = computed(() => {
    const runLaps = this.liveLaps();
    return runLaps?.runId === this.runId() ? runLaps : undefined;
  });
  /** The selected track's laps on the current run, oldest first */
  laps = computed(
    () => {
      const track = this.selectedTrack();
      return (track && this.runLaps()?.laps[track.id]) ?? [];
    },
    { equal: sameJson }
  );
  /** The lowest and highest speed and HV power of those laps, which have their samples only once ticked */
  ranges = computed(() => {
    const track = this.selectedTrack();
    return track && this.runLaps()?.ranges?.[track.id];
  });
  /** The selected track's lap being driven. Apart from `laps`, as it changes every second and they mustn't */
  live = computed<ShownLiveLap | null>(
    () => {
      const track = this.selectedTrack();
      const live = track && this.runLaps()?.live[track.id];
      // Now, while GPS is stale: with the car or the socket gone, scylla sends nothing that would end the lap
      const now = this.lastFixAt + this.gpsStaleForMs();
      return live && now - live.startedAt <= MAX_LAP_MS ? live : null;
    },
    { equal: sameJson }
  );
  // What the ticks follow: the run, the track, and the laps there are to tick, by their start
  private tickable = linkedSignal<Omit<Tickable, 'lastLive'>, Tickable>({
    source: () => ({
      runId: this.runId(),
      trackId: this.selectedTrackId(),
      live: this.live()?.startMs ?? null,
      laps: this.laps().map((lap) => lap.startMs)
    }),
    computation: (now, before) => {
      const was = before?.value;
      const sameRun = was && was.runId === now.runId && was.trackId === now.trackId;
      const ended = sameRun && was.lastLive !== null && now.laps.includes(was.lastLive) ? was.lastLive : null;
      return { ...now, lastLive: now.live ?? ended };
    },
    equal: sameJson
  });
  /**
   * The ticked laps by their start: at most two, in tick order. A new run or track starts with the live lap ticked. As
   * a live lap ticked alone ends, its tick passes to the next; one ticked with a past lap keeps its tick, so the two
   * compare whole, or passes it on too if it ends untimed. A tick whose lap is gone, as after the start line moved, is
   * dropped, and with none left the live lap is ticked again, unless the engineer unticked every lap. Coming back to the
   * page goes on from the ticks it was left with.
   */
  private ticks = linkedSignal<Tickable, number[]>({
    source: this.tickable,
    computation: (now, previous) => {
      // The run isn't known while the socket is down
      const before = previous?.source.runId === undefined ? this.left.ticks : previous;
      const fresh = now.live === null ? [] : [now.live];
      if (!before || before.source.runId !== now.runId || before.source.trackId !== now.trackId) return fresh;
      const { value: ticked, source: was } = before;
      const handOver =
        was.lastLive !== null && now.live !== null && now.live !== was.lastLive && sameJson(ticked, [was.lastLive]);
      if (handOver) return fresh;
      const kept = ticked.flatMap((startMs) =>
        startMs === now.live || now.laps.includes(startMs) ? startMs : startMs === was.lastLive ? fresh : []
      );
      const untickedByHand = ticked.length === 0 && was.lastLive !== null;
      return kept.length === 0 && !untickedByHand ? fresh : kept;
    },
    equal: sameJson
  });
  /** The ticked laps by their start. Only toggleTick changes them, so there are never over two */
  readonly ticked = this.ticks.asReadonly();
  /** How the laps table sorts its completed laps; newest first while null */
  lapSort = signal<LapSort | null>(this.left.sort ?? null);
  /** The laps table's columns after # and Time: the Topics menu shows and hides them, dragging a title orders them */
  columns = signal(this.saved.columns);
  /** Those the table shows */
  shownColumns = computed(() => this.columns().flatMap(({ id, shown }) => (shown ? [id] : [])), { equal: sameJson });
  private pageWidthPx = toSignal(fromEvent(window, 'resize').pipe(map(() => window.innerWidth)), {
    initialValue: window.innerWidth
  });
  // As wide as the sidebar was last made. It can be narrower, while its columns or the page don't need or fit that
  private askedPx = signal(this.saved.sidebarPx);
  /** As wide as the sidebar goes: enough for the laps table's columns, as more would only take from the map */
  maxSidebarPx = computed(() =>
    Math.max(SIDEBAR_PX, Math.min(widthFor(this.shownColumns()), this.pageWidthPx() - MIN_MAP_PX))
  );
  /** The sidebar's width, on both tabs so that switching doesn't move the map */
  sidebarPx = computed(() => Math.min(this.askedPx(), this.maxSidebarPx()));
  /** Whether the laps table is wider than the sidebar, so it scrolls sideways */
  tableScrolls = computed(() => widthFor(this.shownColumns()) > this.sidebarPx());
  /**
   * The ticked completed laps' details, by their start and end. They load as the ticks change, and again each time scylla
   * sends the laps, as a late energy reading may have changed only a lap's samples. The last ones stay until then.
   */
  private details: Signal<{ startMs: number; endMs: number; detail: LapDetail | null }[]> = toSignal(
    toObservable(
      computed(() => ({
        runId: this.runId(),
        laps: this.laps().filter((lap) => this.ticked().includes(lap.startMs)),
        sent: this.sentLaps()
      }))
    ).pipe(
      switchMap(({ runId, laps }) =>
        runId === undefined ? EMPTY : combineLatest(laps.map((lap) => this.loadDetail(runId, lap))).pipe(defaultIfEmpty([]))
      )
    ),
    { initialValue: [] }
  );
  /** The ticked laps, newest first: the focus, then the ghost. The live lap keeps its start, so its tick, as it ends */
  tickedLaps = computed((): TickedLap[] => {
    const [laps, live, ticked] = [this.laps(), this.live(), this.ticked()];
    return [
      ...(live && ticked.includes(live.startMs)
        ? [{ number: laps.length + 1, live: true as const, lap: live, detail: live }]
        : []),
      ...laps
        .map((lap, index) => ({ number: index + 1, live: false as const, lap, detail: this.asked(lap)?.detail ?? null }))
        .filter(({ lap }) => ticked.includes(lap.startMs))
        .reverse()
    ];
  });
  /**
   * The ticked laps' lines, in tickedLaps' order, cut between their crossings, the live lap's up to the latest fix. While
   * a lap is ticked they stand in for the trace, on the map and under the cursor.
   */
  tickedLines = computed(() => this.tickedLaps().map((ticked) => this.lineOf(ticked)), { equal: sameLines });
  private saving = false;
  /** The timing line being placed, if any; selecting another track, or this one's deletion, stops it */
  placing = linkedSignal<number | undefined, LineSpec | null>({
    source: () => this.selectedTrack()?.id,
    computation: () => null
  });
  /** Its first end, once placed; the next end saves the line */
  pendingEnd = linkedSignal<LineSpec | null, Coordinate | null>({ source: this.placing, computation: () => null });
  /** The map's right-click menu, while it's open: the map point it's for, and where on the screen it hangs from */
  contextMenu = linkedSignal<number | undefined, ContextMenu | null>({
    source: () => this.selectedTrack()?.id,
    computation: () => null
  });
  /** Where the pointer is over the map, and what's drawn under it */
  cursor = signal<Cursor | null>(null);
  // A computed, so a moved start line or another track with one keeps the tab the user picked.
  private hasStartLine = computed(() => !!this.selectedTrack()?.startLine);
  /**
   * The sidebar's tab: Laps once the selected track has a start line to time laps, Track until then. Laps too while the
   * saved track is still to come, as it most likely has one, so that the page doesn't open on Track for a moment.
   */
  tab = linkedSignal<boolean, SidebarTab>({
    source: () => this.hasStartLine() || this.trackLoading(),
    computation: (timesLaps) => (timesLaps ? 'laps' : 'track')
  });
  /** Whether the Laps tab's sections are open; Compare starts closed, as the lap list grows under it */
  compareOpen = signal(false);
  lapsOpen = signal(true);
  // When the last fix reached the page, on the browser's clock. Until the first, when the page opened, so a car whose
  // GPS is already off turns stale too.
  private lastFixAt = Date.now();
  private staleFor = signal(0);
  /**
   * How long GPS has been stale: ms since the last fix reached the page, from the car or through the socket, and 0 until
   * that's over GPS_STALE_MS, so fixes that keep coming don't wake the page every tick. A new run doesn't reset it, as
   * GPS that was off is still off.
   */
  readonly gpsStaleForMs = this.staleFor.asReadonly();
  /** Whether the socket is up. While it's down no fix comes either, which isn't the car's GPS */
  readonly connected = toSignal(this.storage.getCurrentRunId().pipe(map((runId) => runId !== undefined)));
  /** Whether GPS is stale: the car grays, and the live lap's Δ best is paused */
  readonly gpsStale = computed(() => this.gpsStaleForMs() > GPS_STALE_MS);
  /** View options' Fault pins; on to start, so no fault is missed */
  faultPins = signal(true);
  /** View options' Color by (color-by.ts) */
  colorBy = signal(this.saved.colorBy);
  /** The fault pin whose popover is open, by its key: the hover readout gives way to it */
  openPin = signal<string | null>(null);
  /** The scale the focus lap's line is colored on, which the line and the map key share */
  readonly colorScale = computed(() => colorScale(this));

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.left.ticks = { source: this.tickable(), value: this.ticked() };
      this.left.sort = this.lapSort();
      this.left.liveStarts = this.liveStarts;
    });
    effect(() =>
      saveView({
        trackId: this.selectedTrackId(),
        columns: this.columns(),
        sidebarPx: this.askedPx(),
        colorBy: this.colorBy()
      })
    );
    // Frames the track's lines once there's a map and a track, whichever comes last: scylla sends the tracks up to a
    // second after the page opens, so the saved one can come after the map. Only as another is selected, as a line being
    // placed or moved shouldn't move the map, and not over a trace, which is most likely on that track already.
    const trackToFrame = computed(() => this.map() && this.selectedTrack()?.id);
    effect(() => {
      if (trackToFrame() !== undefined && untracked(this.trace).length === 0) untracked(() => this.frame());
    });
    toObservable(this.runId)
      .pipe(
        switchMap((runId) => {
          this.traceFixes.set([]);
          this.followCar = true;
          if (runId === undefined) return EMPTY;
          // The stored trace again each time the socket comes back, for the fixes missed while it was down
          const connections = this.storage.getCurrentRunId().pipe(
            distinctUntilChanged(),
            filter((current) => current === runId)
          );
          return merge(connections.pipe(switchMap(() => this.history(runId))), this.liveTrace());
        }),
        takeUntilDestroyed()
      )
      .subscribe();
    interval(GPS_TICK_MS)
      .pipe(takeUntilDestroyed())
      .subscribe(() => {
        const ageMs = Date.now() - this.lastFixAt;
        if (ageMs > GPS_STALE_MS) this.staleFor.set(ageMs);
      });
  }

  /** Takes the map once it has loaded, and frames what there is to show */
  mapLoaded(map: MapLibreMap) {
    this.map.set(map);
    // Open on the venues the offline map covers, not the whole world; a trace, if there is one, is framed after.
    const coverage = map.getSource<VectorTileSource>('basemap')?.bounds;
    if (coverage) map.fitBounds(coverage, { padding: FIT_PADDING, animate: false });
    this.fit(this.trace());
  }

  /**
   * scylla's laps, with when each live lap began on the browser's clock, as the car's may be skewed: as long ago as its
   * newest fix is into it. A fix that took longer to arrive, or stands still in a GPS dropout, would put that later, so
   * for one lap it only moves earlier, and the running time never steps back.
   */
  private showLive(runLaps: RunLaps): ShownRunLaps {
    const now = Date.now();
    const starts = new Map<number, number>();
    const live = Object.entries(runLaps.live ?? {}).map(([trackId, lap]) => {
      const startedAt = Math.min(this.liveStarts.get(lap.startMs) ?? Infinity, now - (lap.lastFixMs - lap.startMs));
      starts.set(lap.startMs, startedAt);
      return [trackId, { ...NOT_SENT, ...NOT_SENT_LIVE, ...lap, startedAt }] as const;
    });
    this.liveStarts = starts;
    const laps = Object.entries(runLaps.laps).map(
      ([trackId, laps]) => [trackId, laps.map((lap) => ({ ...NOT_SENT, ...NOT_SENT_COMPLETED, ...lap }))] as const
    );
    return { ...runLaps, laps: Object.fromEntries(laps), live: Object.fromEntries(live) };
  }

  /** Ticks or unticks a lap by its start; a third lap stays unticked, as its box is disabled */
  toggleTick(startMs: number) {
    this.ticks.update((ticked) =>
      ticked.includes(startMs) ? ticked.filter((key) => key !== startMs) : ticked.length < 2 ? [...ticked, startMs] : ticked
    );
  }

  /** Moves a column of the laps table to `target`'s place */
  moveColumn(column: OptionalColumn, target: OptionalColumn) {
    this.columns.update((columns) => withMoved(columns, column, target));
  }

  /** Makes the sidebar `px` wide, or as near as it goes */
  sizeSidebar(px: number) {
    this.askedPx.set(Math.min(Math.max(px, SIDEBAR_PX), this.maxSidebarPx()));
  }

  /** Shows a tab; the Aria tab list reports its value as a string */
  selectTab(tab: string | undefined) {
    if (tab === 'track' || tab === 'laps') this.tab.set(tab);
  }

  /** Frames what there is to show again as the map's size changes with the sidebar's, unless the user has moved the map */
  mapResized() {
    if (this.followCar) this.frame();
  }

  /** Stops refitting to the trace, once the user has moved the map */
  stopFollowing() {
    this.followCar = false;
  }

  /**
   * The cursor and what's drawn under it: the nearest point of the ticked laps' lines, else the recent trace's nearest
   * fix. While comparing, the focus's line comes first: where the two run together, the nearest would switch between
   * laps, and the time shown with it, as the pointer moves.
   */
  cursorAt(map: MapLibreMap, point: Coordinate): Cursor {
    const lines = this.tickedLines();
    const toScreen = (coordinate: Coordinate) => map.project(coordinate);
    const onLines = () => pointOnLines(lines.slice(0, 1), point, toScreen) ?? pointOnLines(lines, point, toScreen);
    return { point, fix: lines.length > 0 ? onLines() : fixAt(this.recentTrace(), point, toScreen) };
  }

  cancelPlacing() {
    this.placing.set(null);
  }

  selectTrack(track: Track) {
    this.selectedTrackId.set(track.id);
  }

  togglePlacing(spec: LineSpec) {
    this.placing.set(this.placing() === spec ? null : spec);
  }

  /** Starts placing `spec` with its first end at `point`, from the map's right-click menu */
  placeFrom(spec: LineSpec, point: Coordinate) {
    this.placing.set(spec);
    // Set after placing: a change of placing resets the end placed.
    this.pendingEnd.set(point);
  }

  /** Places an end of the line being placed: the first, or the second, which saves the line */
  placeEnd(end: Coordinate) {
    const spec = this.placing();
    const a = this.pendingEnd();
    if (!spec) return;
    if (!a) this.pendingEnd.set(end);
    else this.editLine(spec, () => ({ a, b: end }));
  }

  /** Creates a track and selects it, returning whether it was created */
  async createTrack(name: string): Promise<boolean> {
    this.placing.set(null);
    const added = await this.write<Track>('Save Failed', () => addTrack(name));
    if (!added) return false;
    this.selectedTrackId.set(added.id);
    return true;
  }

  async moveLineEnd(spec: LineSpec, end: keyof TimingLine, axis: keyof Coordinate, input: HTMLInputElement) {
    const value = input.valueAsNumber;
    // Emptied, or not a number: the last one comes back
    if (!isNaN(value) && (await this.editLine(spec, (line) => line && { ...line, [end]: { ...line[end], [axis]: value } })))
      return;
    const shown = this.selectedTrack()?.[spec.field]?.[end];
    if (shown) input.value = shown[axis].toFixed(6);
  }

  clearLine(spec: LineSpec) {
    this.editLine(spec, () => null);
  }

  confirmDelete(track: Track) {
    this.confirmService.confirm({
      header: 'Delete track',
      message: `Delete "${track.name}" and its timing lines?`,
      acceptLabel: 'Delete',
      rejectLabel: 'Cancel',
      danger: true,
      accept: () => this.write<string>('Delete Failed', () => deleteTrack(track.id))
    });
  }

  /** Saves the selected track's line as `edit` makes it, returning whether scylla saved it */
  async editLine(spec: LineSpec, edit: (line: TimingLine | null) => TimingLine | null): Promise<boolean> {
    const track = this.selectedTrack();
    if (!track) return false;
    this.placing.set(null);
    return !!(await this.write<Track>('Save Failed', () => editTrackLine(track.id, spec.kind, edit(track[spec.field]))));
  }

  private liveTrace() {
    let lastReceived: Fix | undefined;
    let inJump = false;
    return this.storage.get(topics.gpsLocation()).pipe(
      tap((value) => {
        const point = toFix(value);
        // MapLibre throws on a fix off the globe or not a number, which would end this stream, and the stored history may
        // already hold one; (0, 0) is where a receiver without a fix reports.
        if (!(Math.abs(point.lat) <= 90 && Math.abs(point.lon) <= 180) || (point.lat === 0 && point.lon === 0)) return;
        const last = this.trace().at(-1);
        // One that arrives late says nothing of where the car is now, so it can't begin or end a jump
        if (last && point.timeMs <= last.timeMs) return;
        const jumped = lastReceived && !plausible(lastReceived, point);
        lastReceived = point;
        // Judged as the jump begins, as a second later the car could have driven there
        if (jumped) inJump = !!last && isJump(last, point);
        if (jumped || (last && !continues(last, point, inJump))) return;
        inJump = false;
        // A fix the trace skips (a receiver's (0, 0), or one no newer than the last) doesn't move the car, so it doesn't
        // count as GPS.
        this.lastFixAt = Date.now();
        this.staleFor.set(0);
        this.traceFixes.update((trace) => [...trace.filter((fix) => fix.timeMs >= point.timeMs - MAX_LAP_MS), point]);
        const map = this.map();
        if (this.trace().length === 1) this.fit(this.trace());
        else if (map && this.followCar && outOfSight(map, point)) this.fit(this.trace(), map.getZoom() - REFIT_ZOOM_STEP);
      })
    );
  }

  /**
   * The stored trace. The live one draws while it loads, so a failure toasts instead of covering the map. scylla can read
   * it a second or two before its live fixes start to reach this page, on a slow computer or network: if the first live
   * one shows that some between are missing, the stored trace, which has them by then, is loaded once more.
   */
  private history(runId: number) {
    const load = () =>
      from(this.request<Fix[]>('GPS History Unavailable', () => getTrace(runId))).pipe(
        filter((history) => history !== null),
        map((history) => {
          const lastTimeMs = history.at(-1)?.timeMs ?? -Infinity;
          this.traceFixes.update((live) => [...history, ...live.filter((fix) => fix.timeMs > lastTimeMs)]);
          if (this.followCar) this.fit(this.trace());
          return lastTimeMs;
        })
      );
    return load().pipe(
      switchMap((lastTimeMs) =>
        this.storage.get(topics.gpsLocation()).pipe(
          map(() => this.trace().find((fix) => fix.timeMs > lastTimeMs)),
          first((next) => next !== undefined),
          filter((next) => next.timeMs - lastTimeMs > MISSED_FIXES_MS),
          switchMap(load)
        )
      )
    );
  }

  // The last copy, if any, until this one is in, and still if it fails: Wi-Fi dropping doesn't take a lap off the map
  private loadDetail(runId: number, lap: TimedLap) {
    const { startMs, endMs } = lap;
    const asked = this.asked(lap);
    const last = asked?.detail ?? null;
    // Only the first failure shows, not one each time scylla sends the laps: an older one does every second, and has no
    // details to load
    const summary = asked ? null : 'Lap Unavailable';
    return from(this.request<LapDetail>(summary, () => getLap(runId, startMs, endMs))).pipe(
      map((detail) => detail ?? last),
      startWith(last),
      map((detail) => ({ startMs, endMs, detail }))
    );
  }

  private asked({ startMs, endMs }: TimedLap) {
    return this.details().find((asked) => asked.startMs === startMs && asked.endMs === endMs);
  }

  private lineOf(ticked: TickedLap): Fix[] {
    if (ticked.live) return traceBetween(this.trace(), ticked.lap.startMs, Infinity);
    const { startMs, endMs } = ticked.lap;
    if (ticked.detail) return traceBetween(ticked.detail.path, startMs, endMs);
    // Until its path loads, a recent lap is in the trace. One only partly in it waits, as the part would look like all.
    const trace = this.trace();
    return trace.length > 0 && trace[0].timeMs <= startMs ? traceBetween(trace, startMs, endMs) : [];
  }

  // One write at a time: a click, drag or edit made while one saves is dropped.
  private async write<T>(summary: string, send: () => Promise<Response>): Promise<T | null> {
    if (this.saving) return null;
    this.saving = true;
    const result = await this.request<T>(summary, send);
    this.saving = false;
    return result;
  }

  // Null if it failed, with a toast unless `summary` is null
  private async request<T>(summary: string | null, send: () => Promise<Response>): Promise<T | null> {
    let detail = 'Network error';
    try {
      const response = await send();
      if (response.ok) return await response.json();
      detail = await response.text();
    } catch {
      // Never reached scylla, or lost on the way back
    }
    if (summary) this.toastService.add({ severity: 'error', summary, detail });
    return null;
  }

  // The trace or, before the car drives, where the selected track's lines are
  private frame() {
    const [trace, track] = [this.trace(), this.selectedTrack()];
    if (trace.length === 0 && track) this.fit(linePoints(track));
    else this.fit(trace);
  }

  private fit(points: Coordinate[], maxZoom = MAX_FIT_ZOOM) {
    const map = this.map();
    if (!map || points.length === 0) return;
    const bounds = points.reduce((bounds, point) => bounds.extend(point), new LngLatBounds(points[0], points[0]));
    map.fitBounds(bounds, { padding: FIT_PADDING, maxZoom, animate: false });
  }
}
