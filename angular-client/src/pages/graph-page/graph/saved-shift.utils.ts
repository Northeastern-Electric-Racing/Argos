/** The furthest the saved graph slides either way: past any late launch, and a finite range for the lane's slider. */
export const MAX_SHIFT_MS = 60 * 60 * 1000;

/** A shift the saved graph can take: whole milliseconds, within MAX_SHIFT_MS. */
export function toShift(ms: number): number {
  // + 0 turns -0, which reads as an earlier shift, into 0
  return Math.round(Math.max(-MAX_SHIFT_MS, Math.min(MAX_SHIFT_MS, ms))) + 0;
}

/** A shift's size in minutes and seconds, to the hundredth shown; `later` is undefined for one that shows as 0. */
function shiftParts(ms: number): { later: boolean | undefined; minutes: number; seconds: string } {
  const hundredths = Math.round(Math.abs(ms) / 10);
  return {
    later: hundredths === 0 ? undefined : ms > 0,
    minutes: Math.floor(hundredths / 6000),
    seconds: ((hundredths % 6000) / 100).toFixed(2)
  };
}

/** A shift as the page shows it: `+6.25 s` (later), `−1:06.25` (earlier). */
export function formatShift(ms: number): string {
  const { later, minutes, seconds } = shiftParts(ms);
  const sign = later === undefined ? '' : later ? '+' : '−';
  return sign + (minutes ? `${minutes}:${seconds.padStart(5, '0')}` : `${seconds} s`);
}

/** A shift in words, for a screen reader. */
export function describeShift(ms: number): string {
  const { later, minutes, seconds } = shiftParts(ms);
  if (later === undefined) return 'Not shifted';
  const minutePart = minutes ? `${minutes} minute${minutes === 1 ? '' : 's'} ` : '';
  return `${minutePart}${seconds} seconds ${later ? 'later' : 'earlier'}`;
}

type TimeRange = { min: number; max: number };

/** The live chart's plot area (CSS px within the canvas) and the x window it shows. */
export type PlotView = TimeRange & { left: number; right: number; bottom: number };

/** Where a time range falls across the plot: px from the plot's left, and whether each of its ends is in view. */
export type SpanInView = { left: number; width: number; start: boolean; end: boolean };

export function spanInView(span: TimeRange, view: Omit<PlotView, 'bottom'>): SpanInView | undefined {
  if (span.min >= view.max || span.max <= view.min) return undefined;
  const scale = (view.right - view.left) / (view.max - view.min);
  const left = (Math.max(span.min, view.min) - view.min) * scale;
  const right = (Math.min(span.max, view.max) - view.min) * scale;
  return { left, width: right - left, start: span.min >= view.min, end: span.max <= view.max };
}
