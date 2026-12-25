import { asSent, noise } from 'src/pages/overlay-bench/synthetic-run.utils';
import { TimeColumn, timeAt, timeColumn, ValueColumn, valueAt, valueColumn } from './packed-columns.utils';

const valuesOf = (column: ValueColumn) => Array.from(column.raw, (_, i) => valueAt(column, i));
const timesOf = (column: TimeColumn) => Array.from(column.raw, (_, i) => timeAt(column, i));
const bytesPerPoint = (column: ValueColumn) =>
  column.raw.BYTES_PER_ELEMENT + ('decimals' in column ? column.decimals.BYTES_PER_ELEMENT : 0);

/** Every value, bit for bit: Object.is tells -0 from 0 and holds NaN equal to itself. */
function expectExact(values: number[]): ValueColumn {
  const column = valueColumn(Float64Array.from(values));
  const read = valuesOf(column);
  expect(read.length).toBe(values.length);
  expect(values.findIndex((value, i) => !Object.is(value, read[i]))).toBe(-1);
  return column;
}

describe('valueColumn', () => {
  it('keeps values with a few decimals as 2-byte integers', () => {
    const column = expectExact([401.3, 401.4, -12.7, 0, 0.1]);

    expect(column).toEqual({ raw: Int16Array.from([4013, 4014, -127, 0, 1]), divisor: 10 });
  });

  it('keeps larger ones as 4-byte integers', () => {
    const column = expectExact([3.9333, 4.2, 3.9334]);

    expect(column).toEqual({ raw: Int32Array.from([39333, 42000, 39334]), divisor: 10_000 });
  });

  it("keeps noisy floats as 4-byte floats and each one's decimals, 5 bytes a point", () => {
    const random = noise(1);
    const values = Array.from({ length: 5000 }, () => asSent((random() - 0.5) * 10 ** (random() * 10 - 5)));

    expect(bytesPerPoint(expectExact(values))).toBe(5);
  });

  it('keeps a float exactly halfway between two decimals, rounded either way', () => {
    // -16487.6875 and 374.203125 as Float4s; their shortest decimals end in a 5 rounded away from or towards zero
    expect(bytesPerPoint(expectExact([-16487.688, -16487.687, 374.20313, 374.20312, 1e-9]))).toBe(5);
  });

  it('keeps floats that were never written as decimals', () => {
    expect(bytesPerPoint(expectExact([Math.fround(0.3), Math.fround(1e-30), Math.fround(1 / 3)]))).toBe(5);
  });

  it('falls back to the numbers themselves, at 8 bytes a point, for values that fit no smaller form', () => {
    expect(bytesPerPoint(expectExact([Math.PI, 1e300, 2 ** 53 + 2, 5e-324]))).toBe(8);
  });

  it.each([
    ['a negative zero', [0.5, -0, 1.5]],
    ['NaN and the infinities', [1, NaN, Infinity, -Infinity]],
    ['integers at and past 32 bits', [2 ** 31 - 1, -(2 ** 31), 2 ** 31]],
    ['a value needing more decimals than the ones before it', [2_000_000, 0.0001]],
    ['no values', []]
  ])('is exact for %s', (_, values) => {
    expectExact(values);
  });

  it('keeps values in the order of its raw numbers, which drawing compares instead', () => {
    const random = noise(2);
    const values = Array.from({ length: 2000 }, () => asSent((random() - 0.5) * 100));
    const { raw } = expectExact(values);

    const byValue = values.map((_, i) => i).sort((a, b) => values[a] - values[b]);
    expect(byValue.every((at, i) => i === 0 || raw[byValue[i - 1]] <= raw[at])).toBe(true);
  });
});

describe('timeColumn', () => {
  it('keeps whole milliseconds as 4-byte offsets from the first', () => {
    const times = [1766620000003, 1766620000013, 1766620000012, 1766621200003];
    const column = timeColumn(Float64Array.from(times));

    expect(column).toEqual({ base: 1766620000003, raw: Int32Array.from([0, 10, 9, 1_200_000]) });
    expect(timesOf(column)).toEqual(times);
  });

  it.each([
    ['fractions of a millisecond', [1766620000000.25, 1766620000000.5]],
    ['a span past 32 bits of milliseconds (24.8 days)', [0, 2 ** 31]],
    ['whole numbers too large to count exactly', [2 ** 53, 2 ** 53 + 2]],
    ['no times', []]
  ])('is exact for %s', (_, times) => {
    expect(timesOf(timeColumn(Float64Array.from(times)))).toEqual(times);
  });
});
