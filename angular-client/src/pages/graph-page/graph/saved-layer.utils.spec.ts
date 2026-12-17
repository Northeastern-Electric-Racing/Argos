import { GraphData } from 'src/utils/types.utils';
import {
  AxisGeometry,
  axisToClip,
  buildLayerView,
  layerColor,
  SAVED_ALPHA,
  savedYLimits,
  toSavedGraph,
  visibleVertices
} from './saved-layer.utils';

/** An epoch time in late 2026, where float32 is ~131 seconds coarse. */
const EPOCH = 1_797_000_000_000;

const clipOf = (axis: AxisGeometry, origin: number, length: number, vertical: boolean, value: number) => {
  const { offset, scale, bias } = axisToClip(axis, origin, length, vertical);
  // As the vertex shader does it, in float32: the uniforms and the stored value are all float32
  const f = Math.fround;
  return f(f(f(f(value - origin) - f(offset)) * f(scale)) + f(bias));
};

describe('toSavedGraph', () => {
  it('stores times relative to the graph start, interleaved with values, as float32', () => {
    const graph = toSavedGraph([
      {
        label: 'A 0',
        data: [
          { x: EPOCH + 10, y: 1 },
          { x: EPOCH + 20, y: 2 }
        ]
      },
      { label: 'B 0', data: [{ x: EPOCH, y: 5 }] }
    ]);

    expect(graph.start).toBe(EPOCH);
    expect(graph.durationMs).toBe(20);
    expect(graph.series.map((s) => s.label)).toEqual(['A 0', 'B 0']);
    expect(Array.from(graph.series[0].points)).toEqual([10, 1, 20, 2]);
    expect(Array.from(graph.series[1].points)).toEqual([0, 5]);
  });

  it('keeps every 10 ms step of a 20-minute graph exact, which epoch float32 times would lose', () => {
    const data: GraphData[] = Array.from({ length: 120_000 }, (_, k) => ({ x: EPOCH + k * 10, y: 0 }));
    const [{ points }] = toSavedGraph([{ label: 'A 0', data }]).series;

    const steps = new Set<number>();
    for (let k = 1; k < 120_000; k++) steps.add(points[2 * k] - points[2 * (k - 1)]);
    expect(Array.from(steps)).toEqual([10]);
    expect(points[2 * 119_999]).toBe(1_199_990);
    // The same times stored as epoch ms collapse onto a handful of float32 values
    const naive = new Set(data.map(({ x }) => Math.fround(x)));
    expect(naive.size).toBeLessThan(20);
  });

  it("records each series' value range, for the y-axes", () => {
    const graph = toSavedGraph([
      {
        label: 'A 0',
        data: [
          { x: 0, y: 3 },
          { x: 1, y: -2 },
          { x: 2, y: 7 }
        ]
      }
    ]);
    expect(graph.series[0]).toMatchObject({ min: -2, max: 7 });
  });

  it('leaves out empty series', () => {
    const graph = toSavedGraph([
      { label: 'A 0', data: [] },
      { label: 'B 0', data: [{ x: 5, y: 1 }] }
    ]);
    expect(graph.series.map((s) => s.label)).toEqual(['B 0']);
    expect(graph.start).toBe(5);
  });
});

describe('axisToClip', () => {
  // A 20-minute x-axis on an 1100 px plot from x = 60 in a 1200 px wide canvas
  const xAxis: AxisGeometry = { min: EPOCH, max: EPOCH + 1_200_000, pixelAtMin: 60, pixelAtMax: 1160 };

  it('maps the axis ends to their pixels, in clip space', () => {
    expect(clipOf(xAxis, EPOCH, 1200, false, EPOCH)).toBeCloseTo((2 * 60) / 1200 - 1, 6);
    expect(clipOf(xAxis, EPOCH, 1200, false, EPOCH + 1_200_000)).toBeCloseTo((2 * 1160) / 1200 - 1, 6);
  });

  it('flips a vertical axis, whose pixels grow downward while clip y grows upward', () => {
    const yAxis: AxisGeometry = { min: -10, max: 200, pixelAtMin: 500, pixelAtMax: 20 };
    expect(clipOf(yAxis, 0, 600, true, -10)).toBeCloseTo(1 - (2 * 500) / 600, 6);
    expect(clipOf(yAxis, 0, 600, true, 200)).toBeCloseTo(1 - (2 * 20) / 600, 6);
    expect(clipOf(yAxis, 0, 600, true, 95)).toBeCloseTo(1 - (2 * 260) / 600, 6);
  });

  it('stays within a tenth of a pixel at the narrowest zoom (1 s), deep into the graph and panned off whole ms', () => {
    // A pan leaves the axis on a fraction of a ms, which the float32 offset rounds by up to 1/16 ms out here
    const min = EPOCH + 1_100_000.0625;
    const zoomed: AxisGeometry = { min, max: min + 1000, pixelAtMin: 60, pixelAtMax: 1160 };
    for (const ms of [0, 9.9375, 499.9375, 989.9375]) {
      const expectedPixel = 60 + (ms / 1000) * 1100;
      const pixel = ((clipOf(zoomed, EPOCH, 1200, false, min + ms) + 1) / 2) * 1200;
      expect(Math.abs(pixel - expectedPixel)).toBeLessThan(0.1);
    }
  });

  it('draws nothing across a zero-width axis rather than dividing by zero', () => {
    const { scale } = axisToClip({ min: 1, max: 1, pixelAtMin: 0, pixelAtMax: 100 }, 0, 100, false);
    expect(scale).toBe(0);
  });
});

describe('layerColor', () => {
  it('is the series color at the saved alpha, premultiplied as the canvas expects', () => {
    const [r, g, b, a] = layerColor('#FF8000');
    expect(a).toBe(SAVED_ALPHA);
    expect(r).toBeCloseTo(SAVED_ALPHA, 6);
    expect(g).toBeCloseTo((128 / 255) * SAVED_ALPHA, 6);
    expect(b).toBe(0);
  });
});

describe('visibleVertices', () => {
  // Times 0, 10, ..., 90
  const points = new Float32Array(Array.from({ length: 10 }, (_, k) => [k * 10, k]).flat());

  it('keeps the points in the range and one either side, so the lines reach both edges', () => {
    expect(visibleVertices(points, 25, 52)).toEqual({ first: 2, count: 5 });
    // Points on the edges are the ends: the segments beyond them are outside
    expect(visibleVertices(points, 30, 50)).toEqual({ first: 2, count: 4 });
  });

  it('keeps every point when the range covers the line', () => {
    expect(visibleVertices(points, -100, 1000)).toEqual({ first: 0, count: 10 });
  });

  it('keeps no segment when the range is clear of the line', () => {
    expect(visibleVertices(points, 200, 300).count).toBeLessThan(2);
    expect(visibleVertices(points, -300, -200).count).toBeLessThan(2);
  });
});

describe('buildLayerView', () => {
  const graph = toSavedGraph([
    { label: 'A 0', data: [{ x: EPOCH, y: 0 }] },
    { label: 'B 0', data: [{ x: EPOCH + 1000, y: 0 }] }
  ]);
  const x: AxisGeometry = { min: EPOCH, max: EPOCH + 2000, pixelAtMin: 50, pixelAtMax: 450 };
  const y: AxisGeometry = { min: 0, max: 10, pixelAtMin: 280, pixelAtMax: 20 };

  it('clips to the plot area in device pixels, from the bottom-left as WebGL counts', () => {
    const view = buildLayerView(
      graph,
      { width: 1000, height: 600, pixelRatio: 2 },
      { left: 50, top: 20, right: 450, bottom: 280 },
      x,
      [
        { ...y, color: '#000000' },
        { ...y, color: '#000000' }
      ]
    );
    expect(view.scissor).toEqual([100, 600 - 560, 800, 520]);
  });

  it("maps each series against its own y-axis, in the canvas's CSS size implied by its device size", () => {
    const other: AxisGeometry = { min: 0, max: 100, pixelAtMin: 280, pixelAtMax: 20 };
    // 1001 device px at a ratio of 2 is a 500.5 CSS px canvas: Chart.js floors the device size, then draws at exactly 2x
    const view = buildLayerView(
      graph,
      { width: 1001, height: 600, pixelRatio: 2 },
      { left: 50, top: 20, right: 450, bottom: 280 },
      x,
      [
        { ...y, color: '#000000' },
        { ...other, color: '#FFFFFF' }
      ]
    );
    expect(view.series[0].x).toEqual(axisToClip(x, EPOCH, 500.5, false));
    expect(view.series[0].y).toEqual(axisToClip(y, 0, 300, true));
    expect(view.series[1].y).toEqual(axisToClip(other, 0, 300, true));
    expect(view.series[1].color).toEqual(layerColor('#FFFFFF'));
  });

  it("draws only the saved points in the x-axis' range, which counts from the graph's start", () => {
    const data = Array.from({ length: 10 }, (_, k) => ({ x: EPOCH + k * 10, y: 0 }));
    const zoomed = toSavedGraph([{ label: 'A 0', data }]);
    const view = buildLayerView(
      zoomed,
      { width: 1000, height: 600, pixelRatio: 2 },
      { left: 50, top: 20, right: 450, bottom: 280 },
      { min: EPOCH + 25, max: EPOCH + 52, pixelAtMin: 50, pixelAtMax: 450 },
      [{ ...y, color: '#000000' }]
    );
    expect(view.series[0]).toMatchObject({ first: 2, count: 5 });
  });
});

describe('savedYLimits', () => {
  const graph = toSavedGraph([
    {
      label: 'A 0',
      data: [
        { x: 0, y: 1 },
        { x: 1, y: 4 }
      ]
    },
    {
      label: 'B 0',
      data: [
        { x: 0, y: -3 },
        { x: 1, y: 2 }
      ]
    },
    { label: 'C 0', data: [{ x: 0, y: 50 }] }
  ]);

  it('spans every saved series on the shared y-axis', () => {
    expect(savedYLimits(graph, ['A 0', 'B 0'], false)).toEqual({ y: { min: -3, max: 50 } });
  });

  it("puts each saved series on its live series' axis when every series has its own, and the rest on the first", () => {
    expect(savedYLimits(graph, ['B 0', 'A 0'], true)).toEqual({
      y: { min: -3, max: 50 },
      y1: { min: 1, max: 4 }
    });
  });

  it('is empty without a saved graph', () => {
    expect(savedYLimits(undefined, ['A 0'], false)).toEqual({});
  });
});
