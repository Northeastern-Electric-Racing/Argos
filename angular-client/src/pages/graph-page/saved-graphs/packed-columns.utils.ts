/**
 * A line's times (epoch ms), smaller than the 8 bytes each takes as a number: whole milliseconds as 4-byte offsets
 * from `base`, or, where those can't hold them, as they are with a base of 0. Read one with timeAt.
 */
export type TimeColumn = { base: number; raw: Int32Array | Float64Array };

/**
 * A line's values, in the smallest of these that gives back every one exactly. Read one with valueAt.
 * - Whole numbers over a power of ten, 2 or 4 bytes each: a CAN signal's 401.3 V is 4013 / 10.
 * - The 4-byte floats scylla-server stores, and a byte each for how many decimals its JSON wrote them with.
 * - The numbers themselves over 1, 8 bytes each.
 *
 * `raw` rises and falls with the values, so comparing its numbers finds the lowest and highest without reading them.
 */
export type ValueColumn =
  | { raw: Int16Array | Int32Array | Float64Array; divisor: number }
  | { raw: Float32Array; decimals: Uint8Array };

/** The powers of ten a double holds exactly. A decimal's digits over one of these is the number its text reads as. */
const POWERS_OF_TEN = Array.from({ length: 23 }, (_, exponent) => Number(`1e${exponent}`));
const INT16_MAX = 2 ** 15 - 1;
const INT32_MAX = 2 ** 31 - 1;

/** Added to a float's decimals when it is halfway between two and its text has the lower one (374.203125 as 374.20312). */
const LOWER = 32;
/** A float's decimals when the value is the float itself, not a decimal rounded to it. */
const NOT_DECIMAL = 255;

export const timeAt = ({ base, raw }: TimeColumn, i: number): number => base + raw[i];

export function valueAt(column: ValueColumn, i: number): number {
  return 'decimals' in column ? decimalOf(column.raw[i], column.decimals[i]) : column.raw[i] / column.divisor;
}

function decimalOf(float: number, decimals: number): number {
  if (decimals === NOT_DECIMAL) return float;
  const power = POWERS_OF_TEN[decimals % LOWER];
  return (Math.round(float * power) - (decimals >= LOWER ? 1 : 0)) / power;
}

export function timeColumn(times: Float64Array): TimeColumn {
  const base = times[0] ?? 0;
  const raw = new Int32Array(times.length);
  for (let i = 0; i < times.length; i++) {
    raw[i] = times[i] - base;
    if (base + raw[i] !== times[i]) return { base: 0, raw: times };
  }
  return { base, raw };
}

export function valueColumn(values: Float64Array): ValueColumn {
  return wholeNumbers(values) ?? floats(values) ?? { raw: values, divisor: 1 };
}

/** The values as whole numbers over the smallest power of ten that suits them all, if they fit in 4 bytes. */
function wholeNumbers(values: Float64Array): ValueColumn | undefined {
  let exponent = 0;
  let largest = 0;
  for (const value of values) {
    while (Math.round(value * POWERS_OF_TEN[exponent]) / POWERS_OF_TEN[exponent] !== value) {
      exponent++;
      if (exponent === POWERS_OF_TEN.length || Math.abs(value) * POWERS_OF_TEN[exponent] > INT32_MAX) return undefined;
    }
    largest = Math.max(largest, Math.abs(value));
  }
  const divisor = POWERS_OF_TEN[exponent];
  const raw = new (largest * divisor > INT16_MAX ? Int32Array : Int16Array)(values.length);
  for (let i = 0; i < values.length; i++) {
    raw[i] = Math.round(values[i] * divisor);
    // The power grew after some values were tried; a larger one can push them past 4 bytes. -0 has no whole number.
    if (!Object.is(raw[i] / divisor, values[i])) return undefined;
  }
  return { raw, divisor };
}

function floats(values: Float64Array): ValueColumn | undefined {
  const raw = Float32Array.from(values);
  const decimals = new Uint8Array(values.length);
  for (let i = 0; i < values.length; i++) {
    const found = decimalsOf(raw[i], values[i]);
    if (found === undefined) return undefined;
    decimals[i] = found;
  }
  return { raw, decimals };
}

/** The decimals that turn a float back into the value it was rounded from, or undefined when none do. */
function decimalsOf(float: number, value: number): number | undefined {
  for (let decimals = 0; decimals < POWERS_OF_TEN.length; decimals++) {
    if (Object.is(decimalOf(float, decimals), value)) return decimals;
    if (Object.is(decimalOf(float, decimals + LOWER), value)) return decimals + LOWER;
  }
  return Object.is(float, value) ? NOT_DECIMAL : undefined;
}

/** A line's points in time order, as drawing needs; those at the same time keep theirs. */
export function inTimeOrder(line: { times: TimeColumn; values: ValueColumn }): { times: TimeColumn; values: ValueColumn } {
  const { times, values } = line;
  const { raw } = times;
  if (raw.every((time, i) => i === 0 || raw[i - 1] <= time)) return line;
  const order = Array.from(raw, (_, i) => i).sort((a, b) => raw[a] - raw[b]);
  const reorder = <T extends TimeColumn['raw'] | ValueColumn['raw'] | Uint8Array>(column: T): T =>
    column.map((_, i) => column[order[i]]) as T;
  return {
    times: { ...times, raw: reorder(raw) },
    values:
      'decimals' in values
        ? { raw: reorder(values.raw), decimals: reorder(values.decimals) }
        : { ...values, raw: reorder(values.raw) }
  };
}
