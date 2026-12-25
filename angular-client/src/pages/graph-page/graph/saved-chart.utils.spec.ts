import { timeColumn, valueAt, valueColumn } from '../saved-graphs/packed-columns.utils';
import {
  AlignedChart,
  measureAlignment,
  measurePlacement,
  sameView,
  seriesExtent,
  thinToColumns,
  visibleSlice
} from './saved-chart.utils';

const times = (...values: number[]) => timeColumn(Float64Array.from(values));
const values = (...numbers: number[]) => valueColumn(Float64Array.from(numbers));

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
    const v = values(100, 5, -3, -100);

    expect(seriesExtent(t, v, 5, 25)).toEqual({ min: -3, max: 5 });
  });

  it('is in the values as saved, however they are packed', () => {
    expect(seriesExtent(times(0, 10, 20), values(401.3, 398.7, 400), 0, 20)).toEqual({ min: 398.7, max: 401.3 });
    expect(seriesExtent(times(0, 10), values(0.33333334, 1.2345678e-7), 0, 20)).toEqual({
      min: 1.2345678e-7,
      max: 0.33333334
    });
  });

  it('is undefined when no point is in the window', () => {
    expect(seriesExtent(times(0, 10), values(1, 2), 20, 30)).toBeUndefined();
  });
});

describe('thinToColumns', () => {
  const view = { min: 0, max: 100, width: 100 }; // 1 px per ms

  it('passes sparse points through as Chart.js points, at their own times', () => {
    const t = times(0, 50, 100);
    const v = values(1, 2, 3);

    expect(thinToColumns(t, v, 0, 3, view)).toEqual([
      { x: 0, y: 1 },
      { x: 50, y: 2 },
      { x: 100, y: 3 }
    ]);
  });

  it('keeps each pixel column to its first, lowest, highest and last points, in time order', () => {
    // 10 points in one pixel column (x 10.0..10.9 ms)
    const at = Array.from({ length: 10 }, (_, i) => 10 + i / 10);

    expect(thinToColumns(times(...at), values(5, 7, 9, 1, 4, 6, 8, 2, 3, 6), 0, 10, view)).toEqual([
      { x: 10, y: 5 },
      { x: at[2], y: 9 },
      { x: at[3], y: 1 },
      { x: at[9], y: 6 }
    ]);
  });

  it('keeps at most four points per column however dense the series, and every extreme', () => {
    const n = 100_000;
    const t = timeColumn(Float64Array.from({ length: n }, (_, i) => (i * 100) / n));
    const v = Float64Array.from({ length: n }, (_, i) => Math.sin(i));

    const thinned = thinToColumns(t, valueColumn(v), 0, n, view);
    expect(thinned.length).toBeLessThanOrEqual(4 * 101);
    expect(Math.max(...thinned.map(({ y }) => y))).toBe(Math.max(...v));
    expect(Math.min(...thinned.map(({ y }) => y))).toBe(Math.min(...v));
    // Sorted by time, as Chart.js expects with parsing off
    expect(thinned.every(({ x }, i) => i === 0 || x > thinned[i - 1].x)).toBe(true);
  });

  it('gives back every point as saved once each has a pixel column to itself', () => {
    const start = 1766620000000;
    const signals = [
      Array.from({ length: 90 }, (_, i) => Math.round(4000 + 37 * Math.sin(i)) / 10),
      Array.from({ length: 90 }, (_, i) => Number(Math.fround(Math.sin(i)).toPrecision(9))),
      Array.from({ length: 90 }, (_, i) => Math.sin(i))
    ];
    for (const signal of signals) {
      const v = values(...signal);
      const t = times(...signal.map((_, i) => start + i));
      const thinned = thinToColumns(t, v, 0, 90, { min: start, max: start + 100, width: 100 });

      expect(thinned).toEqual(signal.map((y, i) => ({ x: start + i, y })));
      expect(signal.every((y, i) => Object.is(valueAt(v, i), y))).toBe(true);
    }
  });

  it('thins only the slice it is given', () => {
    const t = times(0, 10, 20, 30);
    const v = values(1, 2, 3, 4);

    expect(thinToColumns(t, v, 1, 3, view)).toEqual([
      { x: 10, y: 2 },
      { x: 20, y: 3 }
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

describe('measureAlignment', () => {
  /** A linear scale over [min, max], drawn from pixel `from` to pixel `to`. */
  const scale = (min: number, max: number, from: number, to: number) => ({
    min,
    max,
    getPixelForValue: (value: number) => from + ((value - min) / (max - min)) * (to - from)
  });
  const chart = ({ left = 40, yMin = -10 } = {}): AlignedChart => ({
    chartArea: { left, top: 10, right: 500, bottom: 250 },
    scales: { x: scale(0, 1000, left, 500), y: scale(yMin, 10, 250, 10) }
  });
  const measures = (live: AlignedChart, saved: AlignedChart) => measureAlignment(live, saved).map(({ measure }) => measure);

  it('finds nothing when both charts put the plot area and every axis end on the same pixels', () => {
    expect(measureAlignment(chart(), chart())).toEqual([]);
  });

  it('allows up to half a pixel', () => {
    expect(measureAlignment(chart(), chart({ left: 40.5 }))).toEqual([]);
  });

  it('reports a plot area off by more than half a pixel, with both values', () => {
    expect(measureAlignment(chart(), chart({ left: 41 }))).toEqual([
      { measure: 'chartArea.left', live: 40, saved: 41 },
      { measure: 'x.getPixelForValue(min)', live: 40, saved: 41 }
    ]);
  });

  it("reports an axis with another range, by where each chart draws the live axis's ends", () => {
    // From -20 rather than -10: the saved chart draws -10 at 170 px, above the plot's bottom at 250 px
    expect(measureAlignment(chart(), chart({ yMin: -20 }))).toEqual([
      { measure: 'y.getPixelForValue(min)', live: 250, saved: expect.closeTo(170, 9) }
    ]);
  });

  it('reports a scale that gives NaN pixels, as a broken one would', () => {
    const saved = chart();
    saved.scales['y'] = { min: -10, max: 10, getPixelForValue: () => NaN };

    expect(measures(chart(), saved)).toEqual(['y.getPixelForValue(min)', 'y.getPixelForValue(max)']);
  });

  it('reports a saved axis the live chart lacks', () => {
    const saved = chart();
    saved.scales['y1'] = scale(0, 1, 250, 10);

    expect(measures(chart(), saved)).toEqual(['scale y1 (missing from the live chart)']);
  });
});

describe('measurePlacement', () => {
  const box = ({ left = 0, width = 600 } = {}) => ({ left, top: 0, width, height: 300 });

  it('finds nothing for canvases in the same box, to within half a pixel', () => {
    expect(measurePlacement(box(), box({ left: 0.4 }))).toEqual([]);
  });

  it('reports a canvas offset on the page', () => {
    expect(measurePlacement(box(), box({ left: 3 }))).toEqual([{ measure: 'canvas.left', live: 0, saved: 3 }]);
  });

  it('reports a canvas of another size', () => {
    expect(measurePlacement(box(), box({ width: 500 }))).toEqual([{ measure: 'canvas.width', live: 600, saved: 500 }]);
  });
});
