import {
  benchValue,
  buildSavedGraph,
  dueTimes,
  largestMisalignmentPx,
  swingValue,
  BENCH_TOPICS,
  SAVED_DURATION_MS
} from './overlay-bench.utils';

describe('benchValue', () => {
  it('follows the shared harness formula', () => {
    expect(benchValue(0, 0)).toBe(0);
    const t = 1_250;
    const expected = 20 * 3 + 10 * Math.sin((2 * Math.PI * t) / 8_000) + 2 * Math.sin((2 * Math.PI * t) / 137);
    expect(benchValue(3, t)).toBeCloseTo(expected, 12);
  });
});

describe('buildSavedGraph', () => {
  const start = 1_700_000_000_000;
  const saved = buildSavedGraph(start);

  it('has one series per bench topic, keyed as the graph keys live series', () => {
    expect(saved.length).toBe(BENCH_TOPICS);
    expect(saved.map(({ key }) => key)).toEqual(Array.from({ length: 10 }, (_, i) => `Bench/T${i} 0`));
  });

  it('covers 20 minutes at 100 Hz from the moment live plotting starts', () => {
    const [{ times }] = saved;
    expect(times.length).toBe(120_000);
    expect(times[0]).toBe(start);
    expect(times[1] - times[0]).toBe(10);
    expect(times.at(-1)).toBe(start + SAVED_DURATION_MS - 10);
  });

  it('is shifted 1 s from the live lines, so the two differ', () => {
    const { times, values } = saved.at(4)!;
    expect(values[500]).toBeCloseTo(benchValue(4, times[500] + 1_000), 12);
  });
});

describe('swingValue', () => {
  it('swings each line about its own center, several times wider and back over 40 s', () => {
    const spread = (from: number) => {
      const values = Array.from({ length: 500 }, (_, k) => swingValue(2, from + k * 10));
      return Math.max(...values) - Math.min(...values);
    };
    expect(spread(17_500)).toBeGreaterThan(3 * spread(37_500));
    expect(swingValue(2, 0)).toBe(benchValue(2, 0));
  });

  it('can be what a saved graph is made of', () => {
    const { times, values } = buildSavedGraph(0, swingValue).at(3)!;
    expect(values[1_900]).toBeCloseTo(swingValue(3, times[1_900] + 1_000), 12);
  });
});

describe('largestMisalignmentPx', () => {
  const linear = (min: number, max: number, start: number, end: number) => ({
    min,
    max,
    getPixelForValue: (value: number) => start + ((value - min) / (max - min)) * (end - start)
  });
  /** A chart of 1000 ms over 460 px and -10..10 over 240 px, on a 540 x 300 canvas `left` px across the page. */
  const live = { scales: { x: linear(0, 1000, 40, 500), y: linear(-10, 10, 250, 10) }, width: 540, height: 300 };
  const box = { left: 100, top: 20, width: 540, height: 300 };
  const whole = { ...live, box };
  /** A tile of the times 500..600, 46 px wide, which the live chart draws from 270 px. */
  const tile = (moved: Partial<typeof box> = {}, y = live.scales.y) => ({
    scales: { x: linear(500, 600, 0, 46), y },
    width: 46,
    height: 300,
    box: { left: 370, top: 20, width: 46, height: 300, ...moved }
  });

  it('is 0 for charts drawing every value on the same pixel of the page, whole or a tile of it', () => {
    expect(largestMisalignmentPx([whole], whole)).toBe(0);
    expect(largestMisalignmentPx([tile()], whole)).toBeCloseTo(0, 9);
  });

  it('is the largest gap, over every tile, that a move leaves', () => {
    expect(largestMisalignmentPx([tile(), tile({ left: 371.5 })], whole)).toBeCloseTo(1.5, 9);
  });

  it('takes in a stretch: drawn for -10..20, and squeezed to the live range or not', () => {
    const drawnFor20 = linear(-10, 20, 250, 10);
    // The live chart draws -10 at 250 px and 20 at -110 px, 360 px apart: 1.5 times the 240 px of the tile
    const stretched = { top: 20 - 125, height: 450 };
    expect(largestMisalignmentPx([tile(stretched, drawnFor20)], whole)).toBeCloseTo(0, 9);
    expect(largestMisalignmentPx([tile({}, drawnFor20)], whole)).toBeCloseTo(80, 9);
  });

  it('is infinite for an axis the live chart lacks', () => {
    const extra = { ...whole, scales: { ...whole.scales, y1: linear(0, 1, 250, 10) } };
    expect(largestMisalignmentPx([extra], whole)).toBe(Infinity);
  });
});

describe('dueTimes', () => {
  it('gives every 10 ms sample time up to now, so a late timer catches up instead of dropping samples', () => {
    expect(dueTimes(1_000, 1_035)).toEqual([1_000, 1_010, 1_020, 1_030]);
  });

  it('gives nothing before the next sample is due', () => {
    expect(dueTimes(1_000, 999)).toEqual([]);
  });
});
