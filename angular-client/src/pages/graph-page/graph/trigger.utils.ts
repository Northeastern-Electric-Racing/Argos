import { computed, linkedSignal, signal, Signal } from '@angular/core';
import { SavedSeries } from './saved-chart.utils';

/** Which way a signal has to cross the level. */
export type TriggerEdge = 'rising' | 'falling';
export type TriggerCondition = { level: number; edge: TriggerEdge };

/** When a signal crossed the level (epoch ms, between two samples), and how far apart those samples were (ms). */
export type Crossing = { time: number; gapMs: number };

/**
 * How long a signal has to stay past the level to have crossed it, on at least two samples, so a glitch or noise about
 * the level doesn't fire the trigger. It costs no accuracy: the crossing is where the signal went past, not where it
 * was confirmed, and live samples are kept meanwhile.
 */
export const HOLD_MS = 100;
/** Across a longer gap than this, a line between the samples says nothing about when the signal crossed. */
const MAX_INTERPOLATED_GAP_MS = 2_000;

type Sample = { time: number; value: number };

/**
 * Finds a signal's crossings from its samples in time order. The saved graph and the live signal go through the same
 * detector, so whatever it gets slightly wrong (the noise at the level, a coarse sample rate) it gets wrong alike in both.
 */
function crossingDetector({ level, edge }: TriggerCondition) {
  const isPast = (value: number) => (edge === 'rising' ? value > level : value < level);
  let previous: Sample | undefined;
  /** The side of the level the signal is on, leaving out what hasn't lasted HOLD_MS. */
  let past = false;
  let candidate: Crossing | undefined;

  return (time: number, value: number): Crossing | undefined => {
    if (!Number.isFinite(value) || (previous && time < previous.time)) return undefined;
    let confirmed: Crossing | undefined;
    if (!previous) past = isPast(value);
    else if (isPast(value) === past) candidate = undefined;
    else if (!candidate) candidate = crossingBetween(previous, { time, value }, level);
    else if (time - candidate.time >= HOLD_MS) {
      past = !past;
      if (past) confirmed = candidate;
      candidate = undefined;
    }
    previous = { time, value };
    return confirmed;
  };
}

function crossingBetween(from: Sample, to: Sample, level: number): Crossing {
  const gapMs = to.time - from.time;
  if (gapMs > MAX_INTERPOLATED_GAP_MS) return { time: to.time, gapMs };
  return { time: from.time + ((level - from.value) / (to.value - from.value)) * gapMs, gapMs };
}

/** Every crossing in a saved series, in time order. */
export function findCrossings({ times, values }: SavedSeries, condition: TriggerCondition): Crossing[] {
  const detect = crossingDetector(condition);
  const crossings: Crossing[] = [];
  for (let i = 0; i < times.length; i++) {
    const crossing = detect(times[i], values[i]);
    if (crossing) crossings.push(crossing);
  }
  return crossings;
}

export function rangeOf(values: Float64Array): { min: number; max: number } | undefined {
  let min = Infinity;
  let max = -Infinity;
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return min <= max ? { min, max } : undefined;
}

/** Half way up a signal's range, to three digits of that range: a level it is sure to cross, to start from. */
export function midLevel(values: Float64Array): number {
  const range = rangeOf(values);
  if (!range) return 0;
  const { min, max } = range;
  const decimals = max > min ? Math.min(12, Math.max(0, 2 - Math.floor(Math.log10(max - min)))) : 12;
  return Number(((min + max) / 2).toFixed(decimals));
}

/** How often (ms of live data) the live value shown while waiting changes. */
const SHOW_VALUE_EVERY_MS = 250;

export type Trigger = ReturnType<typeof createTrigger>;

/**
 * An oscilloscope's trigger for a saved graph: once armed, live plotting waits until the chosen signal crosses the
 * level, then the saved graph is shifted so that its own crossing sits at the same time. The shift is worked out from
 * the two crossings whenever it is read, never added up, and the saved series are only ever read.
 */
export function createTrigger(source: {
  savedGraph: Signal<readonly SavedSeries[]>;
  /** Whether a saved series' key is also plotted live, so the live signal can cross. */
  plottable: Signal<(key: string) => boolean>;
  realTime: Signal<boolean>;
  /** The saved graph's first sample's time. */
  savedStart: Signal<number>;
  /** Where the saved graph sits before any shift: what is added to its times to draw it. */
  placementMs: Signal<number>;
}) {
  const { savedGraph, plottable, realTime, savedStart, placementMs } = source;
  /** Another saved graph, or historical mode, starts over. */
  const session = () => ({ saved: savedGraph(), realTime: realTime() });
  const armed = linkedSignal({ source: session, computation: () => false });
  const linedUp = linkedSignal({ source: session, computation: (): Crossing | undefined => undefined });

  /** Armed or lined up. */
  const inUse = computed(() => armed() || linedUp() !== undefined);

  const signals = computed(() =>
    savedGraph()
      .map(({ key }) => key)
      .filter((key) => plottable()(key))
  );
  const key = linkedSignal<{ saved: readonly SavedSeries[]; keys: string[]; inUse: boolean }, string | undefined>({
    source: () => ({ saved: savedGraph(), keys: signals(), inUse: inUse() }),
    // Kept while in use, even off the live graph: the saved graph is lined up on it
    computation: ({ saved, keys, inUse: keep }, previous) =>
      previous?.value !== undefined && (keys.includes(previous.value) || (keep && saved === previous.source.saved))
        ? previous.value
        : keys[0]
  });
  const series = computed(() => savedGraph().find((saved) => saved.key === key()));
  const range = computed(() => {
    const saved = series();
    return saved && rangeOf(saved.values);
  });
  const level = linkedSignal<number | null>(() => {
    const saved = series();
    return saved ? midLevel(saved.values) : null;
  });
  const edge = signal<TriggerEdge>('rising');

  const crossings = computed(() => {
    const [saved, at] = [series(), level()];
    return saved && at !== null ? findCrossings(saved, { level: at, edge: edge() }) : [];
  });
  /** Which of them to line up on: the first, until another is chosen. */
  const chosen = linkedSignal({ source: crossings, computation: () => 0 });
  const savedCrossing = computed((): Crossing | undefined => crossings()[chosen()]);

  const waiting = computed(() => armed() && signals().includes(key() ?? ''));
  /** Whole ms, so adding it to an epoch time is exact. */
  const shiftMs = computed(() => {
    const [live, saved] = [linedUp(), savedCrossing()];
    return live && saved ? Math.round(live.time - saved.time - placementMs()) : 0;
  });

  let detect: ReturnType<typeof crossingDetector> | undefined;
  /** Live crossings after the one lined up on, for next(). */
  let later: Crossing[] = [];
  const liveValue = signal<number | undefined>(undefined);
  let shownAt = -Infinity;

  function stop(): void {
    detect = undefined;
    later = [];
    armed.set(false);
  }

  return {
    signals,
    key,
    level,
    edge,
    crossings,
    chosen: chosen.asReadonly(),
    savedCrossing,
    savedStart,
    /** The saved signal's lowest and highest values. */
    range,
    /** Armed and not fired yet: the live lines are held back. */
    waiting,
    inUse,
    /** The live crossing the saved graph is lined up on. */
    linedUp: linedUp.asReadonly(),
    /** How far the saved graph is moved from where it started (ms, later for positive); 0 until lined up. */
    shiftMs,
    /** The live signal's value while waiting, every SHOW_VALUE_EVERY_MS. */
    liveValue: liveValue.asReadonly(),

    chooseCrossing(index: number): void {
      if (index >= 0 && index < crossings().length) chosen.set(index);
    },
    /** Waits for the live signal's next crossing from now. */
    arm(): void {
      const at = level();
      if (at === null || !savedCrossing()) return;
      detect = crossingDetector({ level: at, edge: edge() });
      later = [];
      liveValue.set(undefined);
      shownAt = -Infinity;
      armed.set(true);
    },
    /** Stops waiting; a saved graph already lined up stays so. */
    cancel(): void {
      if (linedUp()) armed.set(false);
      else stop();
    },
    /** Lines up on the live crossing after this one: at once if it has already happened, else by waiting for it. */
    next(): void {
      const crossing = later.shift();
      if (crossing) linedUp.set(crossing);
      else armed.set(true);
    },
    putBack(): void {
      stop();
      linedUp.set(undefined);
    },
    /** Takes each live sample as it arrives. */
    push(from: string, time: number, value: number): void {
      if (!detect || from !== key()) return;
      const crossing = detect(time, value);
      if (time - shownAt >= SHOW_VALUE_EVERY_MS) {
        shownAt = time;
        liveValue.set(value);
      }
      if (!crossing) return;
      if (waiting()) {
        linedUp.set(crossing);
        armed.set(false);
      } else later.push(crossing);
    }
  };
}
