import { packTile, unpackTile } from './tile-codec.utils';

const roundTrip = (times: number[], values: number[]) => {
  const packed = packTile(Float64Array.from(times), Float64Array.from(values));
  const { times: t, values: v } = unpackTile(packed.buffer as ArrayBuffer, times.length);
  return { times: Array.from(t), values: Array.from(v), bytes: packed.byteLength };
};
/** 1,024 samples at 100 Hz, as the server sends them. */
const TIMES = Array.from({ length: 1024 }, (_, i) => 1_712_345_678_901 + i * 10);

/** The shortest decimal that names a 32-bit float, which is how scylla-server's JSON writes one. */
const asServerSends = (value: number) => {
  for (let digits = 1; ; digits++) {
    const short = Number(Math.fround(value).toPrecision(digits));
    if (Math.fround(short) === Math.fround(value)) return short;
  }
};

describe('tile codec', () => {
  it('gives back every time and value exactly', () => {
    const values = TIMES.map((_, i) => asServerSends(400 * Math.sin(i / 40) + Math.cos(i * i)));

    const read = roundTrip(TIMES, values);

    expect(read.times).toEqual(TIMES);
    expect(read.values).toEqual(values);
  });

  it.each([
    ['64-bit values with no short decimal', TIMES.map((_, i) => Math.sin(i) / 3)],
    ['values too small or large to scale', [1e-300, 5e-324, 1.7e308, -1.7e308]],
    ['not-a-number and infinite values', [NaN, Infinity, -Infinity, 1]],
    ['a negative zero', [0, -0, 1, 2]],
    ['whole numbers past 32 bits', [0, 2 ** 53, -(2 ** 53), 1]],
    ['a constant', [0.1, 0.1, 0.1, 0.1]],
    ['a mix of short and long decimals', [0.1, 0.12345678, 1e6, -3]]
  ])('gives back %s exactly', (_, values) => {
    const read = roundTrip(TIMES.slice(0, values.length), values);

    // Object.is, so that -0 and NaN count
    expect(read.values.every((value, i) => Object.is(value, values[i]))).toBe(true);
  });

  it.each([
    ['sub-millisecond times', [0.1, 0.25, 1 / 3, 7]],
    ['times far apart', [0, 1, 2 ** 40, 2 ** 45]],
    ['repeated times', [5, 5, 5, 6]]
  ])('gives back %s exactly', (_, times) => {
    expect(roundTrip(times, [1, 2, 3, 4]).times).toEqual(times);
  });

  it('packs steady times in 2 bytes and a sensor in tenths in 1 or 2, against 16 bytes a sample unpacked', () => {
    const { bytes } = roundTrip(
      TIMES,
      TIMES.map((_, i) => (1000 + Math.round(1000 * Math.sin(i / 40))) / 10)
    );

    expect(bytes / TIMES.length).toBeLessThan(4.1);
  });

  it('spends nothing per sample on a value that never changes', () => {
    const { bytes } = roundTrip(
      TIMES,
      TIMES.map(() => 12.5)
    );

    expect(bytes / TIMES.length).toBeLessThan(2.1);
  });

  it('packs an empty tile', () => {
    expect(roundTrip([], [])).toMatchObject({ times: [], values: [] });
  });
});
