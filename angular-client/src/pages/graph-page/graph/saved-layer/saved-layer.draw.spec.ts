import { buildPath, createWorkerHandler, drawSavedLayer, lowerBound, pathCapacity, seriesExtent } from './saved-layer.draw';
import { FromWorker, SavedLayerView, SavedSeries } from './saved-layer.protocol';

const AREA = { left: 10, top: 20, right: 110, bottom: 220 };

/** A series sampled every `step` ms from `start`, with values from `value`. */
function series(key: string, count: number, value: (i: number) => number, start = 0, step = 1): SavedSeries {
  return {
    key,
    x: Float64Array.from({ length: count }, (_, i) => start + i * step),
    y: Float32Array.from({ length: count }, (_, i) => value(i))
  };
}

/** The (x, y) pairs buildPath wrote. */
function points(out: Float32Array, count: number): [number, number][] {
  return Array.from({ length: count }, (_, i) => [out[2 * i], out[2 * i + 1]]);
}

const view = (overrides: Partial<SavedLayerView> = {}): SavedLayerView => ({
  width: 120,
  height: 240,
  dpr: 1,
  area: AREA,
  x: { min: 0, max: 100 },
  series: {},
  fallback: { min: 0, max: 100 },
  ...overrides
});

describe('saved layer drawing (worker side)', () => {
  describe('lowerBound', () => {
    const xs = Float64Array.from([10, 20, 20, 30]);

    it('finds the first sample at or after a time', () => {
      expect(lowerBound(xs, 5)).toBe(0);
      expect(lowerBound(xs, 20)).toBe(1);
      expect(lowerBound(xs, 25)).toBe(3);
      expect(lowerBound(xs, 31)).toBe(4);
    });
  });

  describe('buildPath', () => {
    it("maps the window's corners onto the plot area's (y grows downwards)", () => {
      const s = { key: 'A 0', x: Float64Array.from([0, 100]), y: Float32Array.from([0, 50]) };
      const out = new Float32Array(pathCapacity(AREA));

      const count = buildPath(s.x, s.y, { min: 0, max: 100 }, { min: 0, max: 50 }, AREA, out);

      expect(points(out, count)).toEqual([
        [10, 220],
        [110, 20]
      ]);
    });

    it('keeps one sample past each edge of the window, so the line runs to the border', () => {
      const s = series('A 0', 11, () => 1, 0, 10);
      const out = new Float32Array(pathCapacity(AREA));

      // Samples every 10 ms: a 35..65 window shows 40..60 and keeps 30 and 70 beyond its edges
      const count = buildPath(s.x, s.y, { min: 35, max: 65 }, { min: 0, max: 2 }, AREA, out);
      const xs = points(out, count).map(([x]) => x);

      expect(count).toBe(5);
      expect(xs[0]).toBeLessThan(AREA.left);
      expect(xs.at(-1)).toBeGreaterThan(AREA.right);
    });

    it("keeps at most four samples per pixel column, among them the column's lowest and highest", () => {
      // 100 samples per pixel column; one spike up and one down in column 42
      const s = series('A 0', 10_000, (i) => (i === 4_250 ? 90 : i === 4_260 ? -90 : 0), 0, 0.01);
      const out = new Float32Array(pathCapacity(AREA));

      const count = buildPath(s.x, s.y, { min: 0, max: 100 }, { min: -100, max: 100 }, AREA, out);
      const drawn = points(out, count);
      const ys = drawn.map(([, y]) => y);

      expect(count).toBeLessThanOrEqual(4 * 101);
      expect(Math.min(...ys)).toBeCloseTo(120 - 90, 4);
      expect(Math.max(...ys)).toBeCloseTo(120 + 90, 4);
      const perColumn = new Map<number, number>();
      drawn.forEach(([x]) => perColumn.set(Math.floor(x), (perColumn.get(Math.floor(x)) ?? 0) + 1));
      expect(Math.max(...perColumn.values())).toBeLessThanOrEqual(4);
    });

    it('draws nothing when the series lies wholly outside the window', () => {
      const s = series('A 0', 10, () => 1, 1_000);
      const out = new Float32Array(pathCapacity(AREA));

      expect(buildPath(s.x, s.y, { min: 0, max: 100 }, { min: 0, max: 2 }, AREA, out)).toBe(0);
      expect(buildPath(new Float64Array(), new Float32Array(), { min: 0, max: 100 }, { min: 0, max: 2 }, AREA, out)).toBe(0);
    });
  });

  it("finds a series' value range", () => {
    expect(seriesExtent(Float32Array.from([3, -2, 7, 1]))).toEqual({ min: -2, max: 7 });
  });

  describe('drawSavedLayer', () => {
    function context() {
      const canvas = document.createElement('canvas');
      canvas.width = 120;
      canvas.height = 240;
      return canvas.getContext('2d')!;
    }

    it("strokes each saved series in its live series' color, on its live axis, clipped to the plot area", () => {
      const ctx = context();
      const stroked: string[] = [];
      vi.spyOn(ctx, 'stroke').mockImplementation(() => stroked.push(ctx.strokeStyle as string));
      const clip = vi.spyOn(ctx, 'clip');
      const rect = vi.spyOn(ctx, 'rect');

      drawSavedLayer(
        ctx,
        [series('A 0', 101, (i) => i), series('B 0', 101, (i) => i)],
        view({
          series: {
            'A 0': { min: 0, max: 100, color: '#008ffb', hidden: false },
            'B 0': { min: 0, max: 100, color: '#00e396', hidden: false }
          }
        }),
        new Float32Array(pathCapacity(AREA))
      );

      expect(stroked).toEqual(['#008ffb', '#00e396']);
      expect(rect).toHaveBeenCalledWith(10, 20, 100, 200);
      expect(clip).toHaveBeenCalled();
    });

    it('leaves out a series the legend hides, and draws one with no live series on the shared axis in grey', () => {
      const ctx = context();
      const stroked: string[] = [];
      vi.spyOn(ctx, 'stroke').mockImplementation(() => stroked.push(ctx.strokeStyle as string));

      drawSavedLayer(
        ctx,
        [series('A 0', 101, (i) => i), series('C 0', 101, (i) => i)],
        view({ series: { 'A 0': { min: 0, max: 100, color: '#008ffb', hidden: true } } }),
        new Float32Array(pathCapacity(AREA))
      );

      expect(stroked).toHaveLength(1);
      expect(stroked[0]).toMatch(/^#9e9e9e$/i);
    });

    it('draws in device pixels on a high-DPI screen, its lines still one device pixel wide (a hairline)', () => {
      const ctx = context();
      const rect = vi.spyOn(ctx, 'rect');
      const widths: number[] = [];
      vi.spyOn(ctx, 'stroke').mockImplementation(() => widths.push(ctx.lineWidth));

      drawSavedLayer(
        ctx,
        [series('A 0', 101, (i) => i)],
        view({ dpr: 2, width: 240, height: 480 }),
        new Float32Array(pathCapacity(AREA, 2))
      );

      expect(rect).toHaveBeenCalledWith(20, 40, 200, 400);
      expect(widths).toEqual([1]);
    });
  });

  describe('createWorkerHandler (the message protocol, worker side)', () => {
    function setup() {
      const canvas = document.createElement('canvas');
      const sent: FromWorker[] = [];
      const scheduled: (() => void)[] = [];
      const handle = createWorkerHandler(
        (message) => sent.push(message),
        (task) => scheduled.push(task)
      );
      handle({ type: 'init', canvas: canvas as unknown as OffscreenCanvas });
      const runScheduled = () => scheduled.splice(0).forEach((task) => task());
      return { canvas, sent, handle, runScheduled, scheduled };
    }

    it('answers new series with their value ranges', () => {
      const { sent, handle } = setup();

      handle({ type: 'series', series: [series('A 0', 3, (i) => [4, -1, 9][i])] });

      expect(sent).toEqual([{ type: 'extents', extents: { 'A 0': { min: -1, max: 9 } } }]);
    });

    it('draws only the latest of the views that arrive before it gets to draw, and says which it drew', () => {
      const { sent, handle, runScheduled, scheduled } = setup();
      handle({ type: 'series', series: [series('A 0', 101, (i) => i)] });

      handle({ type: 'view', seq: 1, view: view() });
      handle({ type: 'view', seq: 2, view: view({ x: { min: 10, max: 60 } }) });
      expect(scheduled).toHaveLength(1);
      runScheduled();
      runScheduled();

      const drawn = sent.filter((message) => message.type === 'drawn');
      expect(drawn).toHaveLength(1);
      expect(drawn[0]).toMatchObject({ type: 'drawn', seq: 2 });
    });

    it("reports a draw from its next task, once the canvas has rasterized and committed the draw's frame", () => {
      const { sent, handle, runScheduled } = setup();

      handle({ type: 'view', seq: 1, view: view() });
      runScheduled();
      expect(sent.filter((message) => message.type === 'drawn')).toHaveLength(0);
      runScheduled();

      const [drawn] = sent.filter((message) => message.type === 'drawn') as Extract<FromWorker, { type: 'drawn' }>[];
      expect(drawn.drawMs).toBeGreaterThanOrEqual(drawn.scriptMs);
      expect(drawn.scriptMs).toBeGreaterThanOrEqual(0);
    });

    it("sizes its canvas to the live canvas's device pixels", () => {
      const { canvas, handle, runScheduled } = setup();

      handle({ type: 'view', seq: 1, view: view({ width: 300, height: 150 }) });
      runScheduled();

      expect([canvas.width, canvas.height]).toEqual([300, 150]);
    });
  });
});
