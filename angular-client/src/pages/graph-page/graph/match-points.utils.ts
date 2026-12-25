import { computed, linkedSignal, Signal, WritableSignal } from '@angular/core';
import type { Chart, Plugin } from 'chart.js';
import { getRelativePosition } from 'chart.js/helpers';
import { DRAG_THRESHOLD_PX, nearestIndex, samplesOf, seriesTitle } from './graph-chart.utils';
import { linesOf, SavedSeries, visibleSlice } from './saved-chart.utils';

type Point = { x: number; y: number };

/** A line's sample near the pointer: where it is drawn (canvas px), its time on the x-axis and its value. */
export type NearSample = Point & { time: number; value: number };

/** How far (px) along the time axis from the pointer a pick may land. */
const SNAP_PX = 12;
/** How far (px) to look for a turn, nearest first: a long Run has more than one within SNAP_PX. */
const TURN_REACHES_PX = [4, 8, SNAP_PX];
/** With this many samples or fewer inside the reach, each can be aimed at on its own. */
const SPARSE_SAMPLES = 8;
/** A turn stands out by at least this many pixels, and this many times the line's typical step between samples. */
const MIN_TURN_PX = 6;
const MIN_TURN_STEPS = 6;
/** How far (px) before a turn to look for the foot of a step it is the top of; one up to half this wide has it found. */
const STEP_PX = 4;
/** How far (px) either side of the pointer samples are looked at: the reach, and a step's foot just outside it. */
const SAMPLES_PX = SNAP_PX + STEP_PX;

const median = (values: number[]): number => values.sort((a, b) => a - b)[values.length >> 1];
const medianOf3 = (a: number, b: number, c: number) => Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));

const nearest = (samples: readonly NearSample[], distance: (sample: NearSample) => number): NearSample | undefined =>
  samples.reduce<NearSample | undefined>((best, s) => (best && distance(best) <= distance(s) ? best : s), undefined);

/**
 * The sample furthest from the straight line between the first and last, and how far (px). Each counts at the median of
 * it and its neighbours, so a lone bad sample doesn't stand out.
 */
function furthest(samples: readonly NearSample[]): { sample: NearSample; height: number } {
  const [first] = samples;
  const last = samples[samples.length - 1];
  const slope = (last.y - first.y) / (last.x - first.x || 1);
  let [sample, height] = [first, 0];
  for (let i = 1; i < samples.length - 1; i++) {
    const y = medianOf3(samples[i - 1].y, samples[i].y, samples[i + 1].y);
    const off = Math.abs(y - (first.y + slope * (samples[i].x - first.x)));
    if (off > height) [sample, height] = [samples[i], off];
  }
  return { sample, height };
}

/**
 * The sample where the line turns the sharpest within `reach` (px) of `x`: a step, a corner or a peak. Undefined where it
 * only runs straight or jitters. A step turns at its foot and at its top, in much the same pixels, so it always counts
 * as its foot: a pick on each graph then lands on the same side of it.
 */
function sharpestTurn(samples: readonly NearSample[], x: number, reach: number): NearSample | undefined {
  const near = samples.filter((sample) => Math.abs(sample.x - x) <= reach);
  if (near.length < 3) return undefined;
  const { sample, height } = furthest(near);
  const step = median(near.slice(1).map(({ y }, i) => Math.abs(y - near[i].y)));
  if (height < Math.max(MIN_TURN_PX, MIN_TURN_STEPS * step)) return undefined;
  const foot = furthest(samples.filter((before) => before.x >= sample.x - STEP_PX && before.x <= sample.x));
  return foot.height >= height / 2 ? foot.sample : sample;
}

/**
 * The sample a pick lands on, of a line's samples from SAMPLES_PX before the pointer to as far after it. A pixel can
 * span a second of a long Run, so a click alone can't be more exact than that: where samples are packed, it lands on
 * the line's nearest turn within SNAP_PX, which is what people line Runs up by, or on the sample under the pointer when
 * there is none. Where samples are apart, the nearest one.
 */
export function pickSample(samples: readonly NearSample[], pointer: Point): NearSample | undefined {
  const near = samples.filter(({ x }) => Math.abs(x - pointer.x) <= SNAP_PX);
  if (near.length <= SPARSE_SAMPLES) return nearest(near, ({ x, y }) => Math.hypot(x - pointer.x, y - pointer.y));
  for (const reach of TURN_REACHES_PX) {
    const turn = sharpestTurn(samples, pointer.x, reach);
    if (turn) return turn;
  }
  return nearest(near, ({ x }) => Math.abs(x - pointer.x));
}

/** How far (px) the pointer is from the line drawn through `points`. */
export function distanceToLine(points: readonly Point[], pointer: Point): number {
  let least = points.length === 1 ? Math.hypot(points[0].x - pointer.x, points[0].y - pointer.y) : Infinity;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const along = ((pointer.x - a.x) * dx + (pointer.y - a.y) * dy) / (dx * dx + dy * dy || 1);
    const t = Math.min(1, Math.max(0, along));
    least = Math.min(least, Math.hypot(a.x + t * dx - pointer.x, a.y + t * dy - pointer.y));
  }
  return least;
}

/** A shift in words, such as "1 min 2.050 s later". */
export function formatShift(ms: number): string {
  const size = Math.abs(ms);
  const minutes = Math.floor(size / 60_000);
  const seconds = `${((size % 60_000) / 1000).toFixed(3)} s`;
  return `${minutes ? `${minutes} min ` : ''}${seconds} ${ms < 0 ? 'earlier' : 'later'}`;
}

/** How far (px) the pointer may be from a line to pick on it, rather than only a time. */
const LINE_REACH_PX = 24;
/** The opacity of the live lines while they aren't the ones to click. */
const DIMMED = 0.2;
const MARK_COLOR = '#fff'; // white, as the axis text
const TRACE_COLOR = 'rgba(255, 255, 255, 0.8)';
/** Pixels an arrow key moves the pointer; ten with Shift. */
const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1]
};

/** A line to pick on, with its samples at the times they are drawn at (so a saved line's include the shift). */
type MatchLine = {
  key: string;
  axisId: string;
  color: string;
  start: number;
  end: number;
  /** The samples in a time range and the one either side, as [time, value]. */
  samples: (min: number, max: number) => [number, number][];
};

/** A picked moment: its time and, when the pointer was on a line, that line's key and the value of the sample it hit. */
type Pick = { time: number; key?: string; value?: number };

/** Which graph the next click picks on. The saved graph's pick is kept at its own time, which no shift changes. */
type Matching = { step: 'saved' } | { step: 'live'; saved: Pick };

function savedLines(chart: Chart<'line'>, series: readonly SavedSeries[], shiftMs: number): MatchLine[] {
  return linesOf(chart, series).map(({ series: { key, times, values }, axisId, color }) => ({
    key,
    axisId,
    color,
    start: times[0] + shiftMs,
    end: times[times.length - 1] + shiftMs,
    samples: (min, max) => {
      const { start, end } = visibleSlice(times, min - shiftMs, max - shiftMs);
      return Array.from({ length: end - start }, (_, i) => [times[start + i] + shiftMs, values[start + i]]);
    }
  }));
}

function liveLines(chart: Chart<'line'>): MatchLine[] {
  return chart.getSortedVisibleDatasetMetas().flatMap(({ index, yAxisID }) => {
    const points = samplesOf(chart, index);
    if (!points.length) return [];
    const { label, borderColor } = chart.data.datasets[index];
    return {
      key: label ?? '',
      axisId: yAxisID ?? 'y',
      color: borderColor as string,
      start: points[0].x,
      end: points[points.length - 1].x,
      samples: (min, max) =>
        points
          .slice(Math.max(0, nearestIndex(points, min) - 1), nearestIndex(points, max) + 2)
          .map(({ x, y }): [number, number] => [x, y])
    };
  });
}

/**
 * Lines a saved graph up with the live one by two clicks: a moment on the saved graph, then the same moment on the live
 * graph. The second sets `shiftMs`, once, so that the two meet; nothing is redrawn but the live chart until then. The
 * saved pick is kept as a time, not a place, so the user can zoom and pan between the clicks, and `active` tells the
 * graph to hold a window that follows the live data.
 *
 * Drags, shift-drags, scrolls and double-clicks keep doing what they do: only a click that didn't move picks. Its
 * plugin goes before any that reads the pointer: while matching it reports the pointer as off the plot, so the live
 * tooltip and crosshair stay away, and draws its own marks.
 */
export function createMatchPoints(source: {
  chart: () => Chart<'line'> | undefined;
  series: Signal<readonly SavedSeries[]>;
  shiftMs: WritableSignal<number>;
  /** A saved line's points as drawn, in canvas pixels. */
  savedPoints: (key: string) => readonly { x: number; y: number }[];
  /** Draws the live chart again, on the next frame. */
  redraw: () => void;
}) {
  const matching = linkedSignal<readonly SavedSeries[], Matching | null>({
    source: source.series,
    computation: () => null
  });
  /** Whether the last click had nothing under it to pick. */
  const missed = linkedSignal({ source: matching, computation: () => false });
  let pointer: { x: number; y: number } | undefined;
  /** Whether Alt is held, to pick the exact time under the pointer. */
  let exact = false;
  let pressedX: number | undefined;
  /** What the last click changed, for a double-click to take back. */
  let beforeClick: { matching: Matching; shiftMs: number } | undefined;

  const prompt = computed(() => {
    const step = matching()?.step;
    if (step && missed()) return `No ${step} data there. Click again`;
    if (step === 'saved') return '1 of 2: Click a moment on the saved graph';
    if (step === 'live') return '2 of 2: Click the same moment on the live graph';
    return source.shiftMs() ? `Saved graph moved ${formatShift(source.shiftMs())}` : 'Saved graph not moved';
  });

  function set(next: Matching | null): void {
    matching.set(next);
    source.redraw();
  }

  /** The lines the next click can pick on: the saved ones, then only the live one of the topic picked, if it is live. */
  function linesToPick(chart: Chart<'line'>, now: Matching): MatchLine[] {
    if (now.step === 'saved') return savedLines(chart, source.series(), source.shiftMs());
    const live = liveLines(chart);
    const same = live.filter(({ key }) => key === now.saved.key);
    return same.length ? same : live;
  }

  /** What a click at a place on the plot would pick on the graph being asked for, or null with no data there. */
  function pickAt(chart: Chart<'line'>, now: Matching, place: { x: number; y: number }): Pick | null {
    const { x: xScale } = chart.scales;
    const time = xScale.getValueForPixel(place.x)!;
    const msPerPx = (xScale.max - xScale.min) / xScale.width;
    const reach = SNAP_PX * msPerPx;
    const lines = linesToPick(chart, now).filter(({ start, end }) => time >= start - reach && time <= end + reach);
    if (!lines.length) return null;

    const near = (line: MatchLine): NearSample[] =>
      line.samples(time - SAMPLES_PX * msPerPx, time + SAMPLES_PX * msPerPx).map(([t, value]) => ({
        x: xScale.getPixelForValue(t),
        y: chart.scales[line.axisId].getPixelForValue(value),
        time: t,
        value
      }));
    // However far the pointer is from the line of the topic already picked, that is the one
    let line = now.step === 'live' ? lines.find(({ key }) => key === now.saved.key) : undefined;
    let least = LINE_REACH_PX;
    for (const candidate of line ? [] : lines) {
      const distance = distanceToLine(near(candidate), place);
      if (distance <= least) [line, least] = [candidate, distance];
    }
    if (!line || exact) return { time, key: line?.key };
    const sample = pickSample(near(line), place);
    return { time: sample?.time ?? time, key: line.key, value: sample?.value };
  }

  /** Picks at a place on the plot: the saved graph's moment, then the live one's, which moves the saved graph. */
  function pick(chart: Chart<'line'>, place: { x: number; y: number }): void {
    const now = matching();
    if (!now) return;
    beforeClick = { matching: now, shiftMs: source.shiftMs() };
    const picked = pickAt(chart, now, place);
    if (!picked) {
      missed.set(true);
    } else if (now.step === 'saved') {
      set({ step: 'live', saved: { ...picked, time: picked.time - source.shiftMs() } });
    } else {
      // Whole milliseconds, as samples are timed, so the shift shown is the one applied
      source.shiftMs.set(Math.round(picked.time - now.saved.time));
      set(null);
    }
  }

  /** Draws one saved line again, white and over the live lines, so it can be followed, and told from its live line. */
  function trace(chart: Chart<'line'>, key: string): void {
    const { ctx, chartArea } = chart;
    ctx.save();
    ctx.beginPath();
    ctx.rect(chartArea.left, chartArea.top, chartArea.width, chartArea.height);
    ctx.clip();
    ctx.beginPath();
    for (const { x, y } of source.savedPoints(key)) ctx.lineTo(x, y);
    ctx.lineWidth = 1.5;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = TRACE_COLOR;
    ctx.stroke();
    ctx.restore();
  }

  /** Marks a picked moment: a line down the plot, a dot on the sample, and a flag that says which graph it is on. */
  function mark(chart: Chart<'line'>, { time, key, value }: Pick, graph: 'Saved' | 'Live', note = ''): void {
    const { ctx, chartArea, scales } = chart;
    const lines = graph === 'Saved' ? savedLines(chart, source.series(), source.shiftMs()) : liveLines(chart);
    const line = lines.find((candidate) => candidate.key === key);
    const x = scales['x'].getPixelForValue(time);
    if (x < chartArea.left || x > chartArea.right) return;
    ctx.save();
    ctx.lineWidth = 1;
    ctx.strokeStyle = MARK_COLOR;
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, chartArea.top);
    ctx.lineTo(Math.round(x) + 0.5, chartArea.bottom);
    ctx.stroke();
    if (line && value !== undefined) {
      ctx.lineWidth = 2;
      ctx.fillStyle = line.color;
      ctx.beginPath();
      ctx.arc(x, scales[line.axisId].getPixelForValue(value), 6, 0, 2 * Math.PI);
      ctx.fill();
      ctx.stroke();
    }
    ctx.font = "14px 'Roboto', sans-serif";
    const text = [line ? `${graph}: ${seriesTitle(line.key)}` : graph, note].filter(Boolean).join(', ');
    const width = ctx.measureText(text).width + 16;
    // Right of the line, or left of it where that would run off the plot; on a phone it may fit neither
    const left = Math.max(chartArea.left, x + 6 + width <= chartArea.right ? x + 6 : x - 6 - width);
    const top = chartArea.top + (graph === 'Saved' ? 4 : 32);
    ctx.fillStyle = 'rgba(30, 30, 30, 0.92)'; // as the tooltip
    ctx.fillRect(left, top, width, 24);
    ctx.fillStyle = MARK_COLOR;
    ctx.textBaseline = 'middle';
    ctx.fillText(text, left + 8, top + 12);
    ctx.restore();
  }

  const plugin: Plugin<'line'> = {
    id: 'matchPoints',
    beforeEvent(_, args) {
      if (!matching()) return;
      const { type, x, y, native } = args.event;
      pointer = type !== 'mouseout' && args.inChartArea && x !== null && y !== null ? { x, y } : undefined;
      exact = (native as MouseEvent | null)?.altKey ?? false;
      args.inChartArea = false;
    },
    afterEvent(_, args) {
      if (matching()) args.changed = true;
    },
    beforeDatasetDraw(chart, { index }) {
      const now = matching();
      const { label } = chart.data.datasets[index];
      if (!now || (now.step === 'live' && linesToPick(chart, now).some(({ key }) => key === label))) return;
      chart.ctx.globalAlpha = DIMMED;
    },
    afterDatasetDraw({ ctx }) {
      ctx.globalAlpha = 1;
    },
    afterDatasetsDraw(chart) {
      const now = matching();
      if (!now) return;
      const next = pointer && !chart.isZoomingOrPanning() ? pickAt(chart, now, pointer) : null;
      const saved = now.step === 'saved' ? next : { ...now.saved, time: now.saved.time + source.shiftMs() };
      if (saved?.key) trace(chart, saved.key);
      if (saved) mark(chart, saved, 'Saved');
      if (next && now.step === 'live') {
        mark(chart, next, 'Live', formatShift(Math.round(next.time - now.saved.time)));
      }
    }
  };

  return {
    plugin,
    active: computed(() => matching() !== null),
    /** Whether the saved graph's moment is picked, so the live one's is being asked for. */
    savedPicked: computed(() => matching()?.step === 'live'),
    prompt,
    start(): void {
      pointer = undefined;
      set({ step: 'saved' });
    },
    /** Stops matching, except mid-drag, where Escape drops the zoom box (as the zoom plugin does). */
    cancel(): void {
      if (!source.chart()?.isZoomingOrPanning()) set(null);
    },
    /** Where a press began, to tell a click from a drag. Its mark goes until the pointer next moves or picks. */
    press(event: MouseEvent): void {
      pressedX = event.clientX;
      pointer = undefined;
    },
    click(event: MouseEvent): void {
      // The second click of a double-click, or the end of a drag, which the zoom plugin acts on past this distance
      if (event.detail > 1 || Math.abs(event.clientX - (pressedX ?? event.clientX)) > DRAG_THRESHOLD_PX) return;
      beforeClick = undefined;
      const chart = source.chart();
      if (!chart) return;
      const place = getRelativePosition(event, chart as Chart);
      if (!chart.isPointInArea(place)) return;
      exact = event.altKey;
      pick(chart, place);
    },
    /** Takes back what the first click of a double-click picked: a double-click only resets the zoom. */
    takeBack(): void {
      if (!beforeClick) return;
      source.shiftMs.set(beforeClick.shiftMs);
      set(beforeClick.matching);
    },
    /** Arrow keys move the pointer, from the middle of the plot at first, and Enter or Space picks there. */
    key(event: KeyboardEvent): void {
      const chart = source.chart();
      const arrow = ARROWS[event.key];
      const picks = event.key === 'Enter' || event.key === ' ';
      if (!matching() || !chart || !(arrow || picks)) return;
      event.preventDefault();
      const { left, right, top, bottom } = chart.chartArea;
      pointer ??= { x: (left + right) / 2, y: (top + bottom) / 2 };
      if (picks) {
        exact = event.altKey;
        pick(chart, pointer);
        return;
      }
      const by = event.shiftKey ? 10 : 1;
      pointer = {
        x: Math.min(right, Math.max(left, pointer.x + arrow[0] * by)),
        y: Math.min(bottom, Math.max(top, pointer.y + arrow[1] * by))
      };
      source.redraw();
    }
  };
}
