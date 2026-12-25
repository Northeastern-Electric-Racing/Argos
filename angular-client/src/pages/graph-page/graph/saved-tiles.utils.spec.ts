import {
  fitPicture,
  MAX_TILE_WIDTH_PX,
  placeTile,
  PlotView,
  startPicture,
  tilesInView,
  tileTimes,
  tileWidthFor
} from './saved-tiles.utils';

/** A 1200 px plot, 40.25 px into its canvas, over 30 s of a saved graph (25 ms a pixel). */
const view = (over: Partial<PlotView> = {}): PlotView => ({
  left: 40.25,
  top: 10,
  right: 1240.25,
  bottom: 410,
  height: 450,
  dpr: 1,
  x: { min: 1_700_000_000_000, max: 1_700_000_030_000 },
  y: new Map([['y', { min: -50, max: 150 }]]),
  look: 'y#008FFB',
  ...over
});
const slid = (from: PlotView, ms: number) => view({ ...from, x: { min: from.x.min + ms, max: from.x.max + ms } });

/** The pixel a view draws a saved time and a value on its y-axis at. */
const pixelOf = ({ left, right, top, bottom, x, y }: PlotView, time: number, value: number) => {
  const range = y.get('y')!;
  return {
    x: left + ((time - x.min) / (x.max - x.min)) * (right - left),
    y: bottom - ((value - range.min) / (range.max - range.min)) * (bottom - top)
  };
};

describe('tileWidthFor', () => {
  it('is a whole number of CSS and of device pixels, so tiles meet without a seam at any browser zoom', () => {
    for (const dpr of [1, 1.100000023841858, 1.25, 1.3333333730697632, 1.5, 2, 2.5, 3]) {
      const width = tileWidthFor(1200, dpr);
      expect(Number.isInteger(width)).toBe(true);
      expect(Math.abs(width * dpr - Math.round(width * dpr))).toBeLessThan(0.01);
      expect(width).toBeGreaterThan(MAX_TILE_WIDTH_PX / 2);
      expect(width).toBeLessThanOrEqual(MAX_TILE_WIDTH_PX);
    }
  });

  it('is at most a sixth of a narrow plot, as on a phone, so one tile stays a small part of a redraw', () => {
    expect(tileWidthFor(300, 3)).toBe(50);
  });

  it('is never under a pixel', () => {
    expect(tileWidthFor(2, 1)).toBe(1);
  });
});

describe('startPicture', () => {
  it('puts its first tile on the device pixel at the left edge of the plot, in place to the pixel', () => {
    const v = view();
    const picture = startPicture(v);
    const fit = fitPicture(picture, v)!;

    expect(fit.exact).toBe(true);
    expect(placeTile(picture, fit, v, 0)).toBe(40);
    // 40.25 px is the view's start, so the tile's edge, 0.25 px earlier, is 6.25 ms before it
    expect(tileTimes(picture, 0).min).toBeCloseTo(v.x.min - 6.25, 3);
  });
});

describe('tilesInView', () => {
  it('covers the whole plot, and only it', () => {
    const v = view();
    const picture = startPicture(v);
    const { first, last } = tilesInView(picture, fitPicture(picture, v)!, v);

    expect(first).toBe(0);
    expect(tileTimes(picture, last).min).toBeLessThan(v.x.max);
    expect(tileTimes(picture, last).max).toBeGreaterThanOrEqual(v.x.max);
  });

  it('moves on as the window scrolls, leaving no gap at either edge at any point', () => {
    const start = view();
    const picture = startPicture(start);
    for (let ms = 0; ms < 60_000; ms += 137) {
      const v = slid(start, ms);
      const fit = fitPicture(picture, v)!;
      const { first, last } = tilesInView(picture, fit, v);
      expect(placeTile(picture, fit, v, first)).toBeLessThanOrEqual(40);
      expect(placeTile(picture, fit, v, last) + picture.tileWidth).toBeGreaterThanOrEqual(1241);
      expect(last - first).toBeLessThanOrEqual(Math.ceil(1201 / picture.tileWidth));
    }
  });
});

describe('fitPicture', () => {
  it.each([1, 1.5, 2])('slides a picture to within half a device pixel of every saved time, at %sx', (dpr) => {
    const start = view({ dpr });
    const picture = startPicture(start);
    // A three-hour session, in uneven steps as live points arrive
    for (let ms = 0; ms < 3 * 3_600_000; ms += 61_234.5) {
      const v = slid(start, ms);
      const fit = fitPicture(picture, v)!;
      expect(fit.exact).toBe(true);
      const { first, last } = tilesInView(picture, fit, v);
      for (const index of [first, last]) {
        const x = placeTile(picture, fit, v, index);
        expect(Math.abs(x - pixelOf(v, tileTimes(picture, index).min, 0).x)).toBeLessThanOrEqual(0.5 / dpr + 1e-3);
        expect(Math.abs(x * dpr - Math.round(x * dpr))).toBeLessThan(1e-6);
      }
    }
  });

  it('keeps tiles side by side as they slide, with no gap or overlap', () => {
    const start = view({ dpr: 1.5 });
    const picture = startPicture(start);
    for (let ms = 0; ms < 5_000; ms += 33) {
      const v = slid(start, ms);
      const fit = fitPicture(picture, v)!;
      expect(placeTile(picture, fit, v, 4) - placeTile(picture, fit, v, 3)).toBeCloseTo(picture.tileWidth, 9);
    }
  });

  it('stretches a picture to a new y range, putting every value where the new range has it', () => {
    const v = view();
    const picture = startPicture(v);
    const taller = view({ y: new Map([['y', { min: -50, max: 200 }]]) });

    const fit = fitPicture(picture, taller)!;

    expect(fit.exact).toBe(false);
    for (const value of [-50, 0, 150]) {
      const drawnAt = pixelOf(v, v.x.min, value).y;
      expect(fit.y + fit.scaleY * drawnAt).toBeCloseTo(pixelOf(taller, v.x.min, value).y, 9);
    }
  });

  it("stretches along x when wider y-axis labels narrow the plot, keeping times on the live chart's pixels", () => {
    const v = view();
    const picture = startPicture(v);
    const narrower = view({ left: 52.5 });

    const fit = fitPicture(picture, narrower)!;

    expect(fit.exact).toBe(false);
    for (const index of [0, 3, 7]) {
      const { min } = tileTimes(picture, index);
      expect(placeTile(picture, fit, narrower, index)).toBeCloseTo(pixelOf(narrower, min, 0).x, 3);
    }
  });

  it('gives up on a stretch past 2x either way, which would draw lines too thick or thin', () => {
    const v = view();
    const picture = startPicture(v);
    const zoomed = view({ x: { min: v.x.min, max: v.x.min + 10_000 } });

    expect(fitPicture(picture, zoomed)).toBeUndefined();
    expect(fitPicture(picture, view({ y: new Map([['y', { min: -500, max: 1_500 }]]) }))).toBeUndefined();
  });

  it('gives up when a size, pixel ratio, axis or color changed', () => {
    const picture = startPicture(view());

    expect(fitPicture(picture, view({ height: 500 }))).toBeUndefined();
    expect(fitPicture(picture, view({ dpr: 2 }))).toBeUndefined();
    expect(fitPicture(picture, view({ look: 'y#00E396' }))).toBeUndefined();
  });

  describe('with several y-axes', () => {
    const axes = (second: { min: number; max: number }) =>
      view({
        y: new Map([
          ['y', { min: 0, max: 10 }],
          ['y1', second]
        ])
      });

    it('stretches when every axis moves alike', () => {
      const both = view({
        y: new Map([
          ['y', { min: 0, max: 20 }],
          ['y1', { min: 0, max: 200 }]
        ])
      });

      expect(fitPicture(startPicture(axes({ min: 0, max: 100 })), both)?.scaleY).toBeCloseTo(0.5, 9);
    });

    it('gives up when one axis moves without the others, as one stretch cannot fit both', () => {
      expect(fitPicture(startPicture(axes({ min: 0, max: 100 })), axes({ min: 0, max: 120 }))).toBeUndefined();
    });
  });
});
