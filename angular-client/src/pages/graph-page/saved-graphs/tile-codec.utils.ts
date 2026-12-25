/** Samples in time order: times (epoch ms) and their values, one buffer each. */
export type Samples = { times: Float64Array; values: Float64Array };

/** Bytes before a column's numbers: their width, their decimal places and their lowest (see packColumn). */
const COLUMN_HEADER_BYTES = 16;
/** Past this many decimal places a column is kept as 64-bit floats. */
const MAX_DECIMALS = 12;

type Packed = Uint8Array | Uint16Array | Uint32Array | Float64Array;

/** An array for `count` numbers of `width` bytes each at `offset`; a width of 0 holds none, since they're all the lowest. */
function columnArray(width: number, buffer: ArrayBuffer, offset: number, count: number): Packed {
  switch (width) {
    case 0:
      return new Uint8Array(buffer, offset, 0);
    case 1:
      return new Uint8Array(buffer, offset, count);
    case 2:
      return new Uint16Array(buffer, offset, count);
    case 4:
      return new Uint32Array(buffer, offset, count);
    default:
      return new Float64Array(buffer, offset, count);
  }
}

/** A column's size, rounded up to 8 bytes so that whatever follows it can be read as 64-bit floats. */
const columnBytes = (width: number, count: number) => COLUMN_HEADER_BYTES + Math.ceil((width * count) / 8) * 8;

/** The fewest decimal places that write every number, or undefined past MAX_DECIMALS. */
function decimalsOf(numbers: Float64Array): number | undefined {
  let decimals = 0;
  let scale = 1;
  for (const number of numbers) {
    while (Math.round(number * scale) / scale !== number) {
      if (++decimals > MAX_DECIMALS) return undefined;
      scale = 10 ** decimals;
    }
  }
  return decimals;
}

type Plan = { width: number; decimals: number; lowest: number };

/**
 * How to pack a column: as whole numbers of its last decimal place, counted up from the lowest, in the narrowest
 * width that fits. Telemetry reaches the client as short decimals (a 32-bit float's JSON), so they fit in 1 to 4 bytes.
 * Every number is checked to come back exactly; if one wouldn't, the column stays 64-bit floats.
 */
function planColumn(numbers: Float64Array): Plan {
  const raw: Plan = { width: 8, decimals: 0, lowest: 0 };
  if (numbers.length === 0) return { ...raw, width: 0 };
  const decimals = decimalsOf(numbers);
  if (decimals === undefined) return raw;
  const scale = 10 ** decimals;
  let lowest = Infinity;
  let highest = -Infinity;
  for (const number of numbers) {
    const whole = Math.round(number * scale);
    if (whole < lowest) lowest = whole;
    if (whole > highest) highest = whole;
  }
  const range = highest - lowest;
  if (!Number.isSafeInteger(lowest) || !Number.isSafeInteger(highest) || range >= 2 ** 32) return raw;
  for (const number of numbers) {
    const offset = Math.round(number * scale) - lowest;
    if (!Object.is((lowest + offset) / scale, number)) return raw;
  }
  const width = range === 0 ? 0 : range < 2 ** 8 ? 1 : range < 2 ** 16 ? 2 : 4;
  return { width, decimals, lowest };
}

function writeColumn(numbers: Float64Array, { width, decimals, lowest }: Plan, buffer: ArrayBuffer, offset: number): void {
  const header = new DataView(buffer, offset, COLUMN_HEADER_BYTES);
  header.setUint8(0, width);
  header.setUint8(1, decimals);
  header.setFloat64(8, lowest, true);
  const out = columnArray(width, buffer, offset + COLUMN_HEADER_BYTES, numbers.length);
  const scale = 10 ** decimals;
  if (width === 8) out.set(numbers);
  else for (let i = 0; i < out.length; i++) out[i] = Math.round(numbers[i] * scale) - lowest;
}

function readColumn(buffer: ArrayBuffer, offset: number, count: number): { numbers: Float64Array; end: number } {
  const header = new DataView(buffer, offset, COLUMN_HEADER_BYTES);
  const width = header.getUint8(0);
  const scale = 10 ** header.getUint8(1);
  const lowest = header.getFloat64(8, true);
  const packed = columnArray(width, buffer, offset + COLUMN_HEADER_BYTES, count);
  const numbers = new Float64Array(count);
  if (width === 8) numbers.set(packed);
  else for (let i = 0; i < count; i++) numbers[i] = (lowest + (packed[i] ?? 0)) / scale;
  return { numbers, end: offset + columnBytes(width, count) };
}

/** Packs a tile's samples losslessly: its times, then its values (see planColumn). */
export function packTile(times: Float64Array, values: Float64Array): Uint8Array {
  const plans = [times, values].map(planColumn);
  const [timesBytes, valuesBytes] = plans.map(({ width }) => columnBytes(width, times.length));
  const buffer = new ArrayBuffer(timesBytes + valuesBytes);
  writeColumn(times, plans[0], buffer, 0);
  writeColumn(values, plans[1], buffer, timesBytes);
  return new Uint8Array(buffer);
}

/** The samples of a tile packed by packTile, which starts at the buffer's start. */
export function unpackTile(tile: ArrayBuffer, count: number): Samples {
  const times = readColumn(tile, 0, count);
  const values = readColumn(tile, times.end, count);
  return { times: times.numbers, values: values.numbers };
}
