import { reduceToColumns, sameView, seriesExtent, visibleSlice } from './saved-layer.utils';

const times = (...values: number[]) => Float64Array.from(values);

/** Pairs [px, value] from a reduced buffer, for readable expectations. */
const pairs = (buffer: Float64Array) =>
  Array.from({ length: buffer.length / 2 }, (_, i) => [buffer[2 * i], buffer[2 * i + 1]]);

describe('visibleSlice', () => {
  it('covers the window plus one point either side, so lines reach the plot edges', () => {
    expect(visibleSlice(times(0, 10, 20, 30, 40, 50), 15, 35)).toEqual({ start: 1, end: 5 });
  });

  it('keeps points exactly on the window edges', () => {
    expect(visibleSlice(times(0, 10, 20, 30), 10, 20)).toEqual({ start: 0, end: 4 });
  });

  it('is empty for no points', () => {
    expect(visibleSlice(times(), 0, 10)).toEqual({ start: 0, end: 0 });
  });

  it('keeps at most one point when the window is past the data', () => {
    expect(visibleSlice(times(0, 10, 20), 100, 200)).toEqual({ start: 2, end: 3 });
    expect(visibleSlice(times(100, 110), 0, 10)).toEqual({ start: 0, end: 1 });
  });
});

describe('seriesExtent', () => {
  it('is the value range of the points inside the window only, as Chart.js fits a y-axis', () => {
    const t = times(0, 10, 20, 30);
    const v = Float64Array.from([100, 5, -3, -100]);

    expect(seriesExtent(t, v, 5, 25)).toEqual({ min: -3, max: 5 });
  });

  it('is undefined when no point is in the window', () => {
    expect(seriesExtent(times(0, 10), Float64Array.from([1, 2]), 20, 30)).toBeUndefined();
  });
});

describe('reduceToColumns', () => {
  const view = { min: 0, max: 100, left: 50, right: 150 }; // 1 px per ms

  it('passes sparse points through, mapped linearly onto the plot', () => {
    const t = times(0, 50, 100);
    const v = Float64Array.from([1, 2, 3]);

    expect(pairs(reduceToColumns(t, v, 0, 3, view))).toEqual([
      [50, 1],
      [100, 2],
      [150, 3]
    ]);
  });

  it('keeps each pixel column to its first, lowest, highest and last points, in time order', () => {
    // 10 points in one pixel column (x 10.0..10.9 ms)
    const t = Float64Array.from({ length: 10 }, (_, i) => 10 + i / 10);
    const v = Float64Array.from([5, 7, 9, 1, 4, 6, 8, 2, 3, 6]);

    expect(pairs(reduceToColumns(t, v, 0, 10, view)).map(([, y]) => y)).toEqual([5, 9, 1, 6]);
  });

  it('draws at most four points per column however dense the series', () => {
    const n = 100_000;
    const t = Float64Array.from({ length: n }, (_, i) => (i * 100) / n);
    const v = Float64Array.from({ length: n }, (_, i) => Math.sin(i));

    const reduced = pairs(reduceToColumns(t, v, 0, n, view));
    expect(reduced.length).toBeLessThanOrEqual(4 * 101);
    // Every column's extremes survive, so the series' own extremes do
    expect(Math.max(...reduced.map(([, y]) => y))).toBe(Math.max(...v));
    expect(Math.min(...reduced.map(([, y]) => y))).toBe(Math.min(...v));
    // Still a line drawn left to right
    expect(reduced.every(([x], i) => i === 0 || x >= reduced[i - 1][0])).toBe(true);
  });

  it('reduces only the slice it is given', () => {
    const t = times(0, 10, 20, 30);
    const v = Float64Array.from([1, 2, 3, 4]);

    expect(pairs(reduceToColumns(t, v, 1, 3, view))).toEqual([
      [60, 2],
      [70, 3]
    ]);
  });
});

describe('sameView', () => {
  const base = [0, 0, 600, 300, 1, 1000, 2000, 'y', -5, 5];

  it('holds for an identical view, as on a live frame that moves no scale', () => {
    expect(sameView(base, [...base])).toBe(true);
  });

  it('breaks when any part of the view changes (zoom, pan, resize, axis range)', () => {
    expect(sameView(base, [0, 0, 600, 300, 1, 1000, 1500, 'y', -5, 5])).toBe(false);
    expect(sameView(base, base.slice(0, -2))).toBe(false);
    expect(sameView(undefined, base)).toBe(false);
  });
});
