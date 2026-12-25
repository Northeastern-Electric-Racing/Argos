import {
  AlignedChart,
  inMemoryLine,
  measureAlignment,
  measurePlacement,
  sameView,
  seriesExtent,
  thinToColumns,
  visibleSlice
} from './saved-chart.utils';

const times = (...values: number[]) => Float64Array.from(values);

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

describe('thinToColumns', () => {
  const view = { min: 0, max: 100, width: 100 }; // 1 px per ms

  it('passes sparse points through as Chart.js points, at their own times', () => {
    const t = times(0, 50, 100);
    const v = Float64Array.from([1, 2, 3]);

    expect(thinToColumns(t, v, 0, 3, view)).toEqual([
      { x: 0, y: 1 },
      { x: 50, y: 2 },
      { x: 100, y: 3 }
    ]);
  });

  it('keeps each pixel column to its first, lowest, highest and last points, in time order', () => {
    // 10 points in one pixel column (x 10.0..10.9 ms)
    const t = Float64Array.from({ length: 10 }, (_, i) => 10 + i / 10);
    const v = Float64Array.from([5, 7, 9, 1, 4, 6, 8, 2, 3, 6]);

    expect(thinToColumns(t, v, 0, 10, view)).toEqual([
      { x: 10, y: 5 },
      { x: t[2], y: 9 },
      { x: t[3], y: 1 },
      { x: t[9], y: 6 }
    ]);
  });

  it('keeps at most four points per column however dense the series, and every extreme', () => {
    const n = 100_000;
    const t = Float64Array.from({ length: n }, (_, i) => (i * 100) / n);
    const v = Float64Array.from({ length: n }, (_, i) => Math.sin(i));

    const thinned = thinToColumns(t, v, 0, n, view);
    expect(thinned.length).toBeLessThanOrEqual(4 * 101);
    expect(Math.max(...thinned.map(({ y }) => y))).toBe(Math.max(...v));
    expect(Math.min(...thinned.map(({ y }) => y))).toBe(Math.min(...v));
    // Sorted by time, as Chart.js expects with parsing off
    expect(thinned.every(({ x }, i) => i === 0 || x > thinned[i - 1].x)).toBe(true);
  });

  it('thins only the slice it is given', () => {
    const t = times(0, 10, 20, 30);
    const v = Float64Array.from([1, 2, 3, 4]);

    expect(thinToColumns(t, v, 1, 3, view)).toEqual([
      { x: 10, y: 2 },
      { x: 20, y: 3 }
    ]);
  });
});

describe('inMemoryLine', () => {
  const series = { key: 'V 0', times: times(0, 10, 20, 30, 40), values: Float64Array.from([1, 5, 2, 8, 3]) };

  it('thins the points in view to the plot, and fits them', () => {
    const line = inMemoryLine(series);

    expect(line.points({ min: 15, max: 25, width: 100 })).toEqual([
      { x: 10, y: 5 },
      { x: 20, y: 2 },
      { x: 30, y: 8 }
    ]);
    expect(line.points({ min: 0, max: 40, width: 1 }).map(({ x }) => x)).toEqual([0, 30, 40]);
    expect(line.extent(15, 35)).toEqual({ min: 2, max: 8 });
  });

  it('is placed by its own key, at its own times, unless told otherwise', () => {
    expect(inMemoryLine(series)).toMatchObject({ id: 'V 0', key: 'V 0', shiftMs: 0 });
    expect(inMemoryLine(series, { id: '7', shiftMs: 500 })).toMatchObject({ id: '7', key: 'V 0', shiftMs: 500 });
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

  it('holds the axis of lines drawn later than their own times to the live x-axis, less the shift', () => {
    const saved = chart();
    saved.scales = { x5000: scale(-5000, -4000, 40, 500), y: saved.scales['y'] };

    expect(measureAlignment(chart(), saved, new Map([['x5000', 5000]]))).toEqual([]);
    expect(measureAlignment(chart(), saved, new Map([['x5000', 4990]]))).toEqual([
      { measure: 'x5000.getPixelForValue(min)', live: 40, saved: expect.closeTo(44.6, 9) },
      { measure: 'x5000.getPixelForValue(max)', live: 500, saved: expect.closeTo(504.6, 9) }
    ]);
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
