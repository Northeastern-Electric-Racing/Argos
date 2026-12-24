/**
 * The saved graph's offset: how many ms later (or, negative, earlier) than its own times the whole graph is drawn.
 * One whole number for all its lines, so nudges add up exactly and 0 puts it back.
 */
const SECOND_MS = 1000;

/** The furthest the saved graph slides either way: a day, longer than any Run, so a typo can't break the scales. */
export const MAX_OFFSET_MS = 24 * 60 * 60 * SECOND_MS;

/** What the nudge buttons move the saved graph by, either way, biggest first. */
export const NUDGES_MS = [10_000, 1_000, 100, 10];

const KEY_NUDGES_MS: Record<string, number> = { ArrowRight: 100, ArrowLeft: -100, ArrowUp: 10, ArrowDown: -10 };
const SHIFT_FACTOR = 10;

/** Whole ms within MAX_OFFSET_MS. */
export function clampOffset(ms: number): number {
  // + 0 turns -0 into 0
  return Math.max(-MAX_OFFSET_MS, Math.min(MAX_OFFSET_MS, Math.round(ms))) + 0;
}

/** An amount of time in seconds, to the hundredth, or to the ms when it has any. */
function seconds(ms: number): string {
  const amount = Math.abs(ms);
  return (amount / SECOND_MS).toFixed(amount % 10 === 0 ? 2 : 3);
}

/** The offset in signed seconds: "+12.34 s", "−3.00 s", "0.00 s". */
export function formatOffset(ms: number): string {
  const sign = ms > 0 ? '+' : ms < 0 ? '−' : '';
  return `${sign}${seconds(ms)} s`;
}

/** The offset in words, for screen readers. */
export function describeOffset(ms: number): string {
  if (ms === 0) return '0 s';
  return `${seconds(ms)} s ${ms > 0 ? 'later' : 'earlier'}`;
}

/** Typed seconds ("12.34", "-3", "+0.5 s") as an offset, or undefined when they don't read as a number. */
export function parseOffset(text: string): number | undefined {
  const [, sign, amount] = /^([+\-−]?)(\d+\.?\d*|\.\d+)\s*s?$/.exec(text.trim()) ?? [];
  if (amount === undefined) return undefined;
  return clampOffset((sign === '' || sign === '+' ? 1 : -1) * Number(amount) * SECOND_MS);
}

/**
 * How far a key press nudges the saved graph: left and right a tenth of a second, up and down a hundredth, ten times
 * that with shift. Undefined for other keys, and with Alt, Ctrl or Cmd, whose arrows are the browser's or the system's.
 */
export function nudgeForKey({ key, shiftKey, altKey, ctrlKey, metaKey }: KeyboardEvent): number | undefined {
  const nudge = KEY_NUDGES_MS[key];
  if (nudge === undefined || altKey || ctrlKey || metaKey) return undefined;
  return shiftKey ? nudge * SHIFT_FACTOR : nudge;
}
