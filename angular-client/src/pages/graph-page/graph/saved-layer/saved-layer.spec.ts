import { Chart, LinearScale, LineController, LineElement, PointElement } from 'chart.js';
import { createSavedLayer, readView, SavedLayerDrawn } from './saved-layer';
import { FromWorker, SavedSeries, ToWorker } from './saved-layer.protocol';

Chart.register(LineController, LineElement, PointElement, LinearScale);

/** A fixed-size chart with two series, the second on its own y-axis. */
function lineChart(): Chart<'line', { x: number; y: number }[]> {
  const canvas = document.createElement('canvas');
  canvas.width = 600;
  canvas.height = 300;
  document.body.appendChild(canvas);
  return new Chart(canvas, {
    type: 'line',
    data: {
      datasets: [
        {
          label: 'A 0',
          borderColor: '#008FFB',
          data: [
            { x: 1_000, y: 1 },
            { x: 9_000, y: 5 }
          ]
        },
        {
          label: 'B 0',
          borderColor: '#00E396',
          yAxisID: 'y1',
          data: [
            { x: 1_000, y: 100 },
            { x: 9_000, y: 300 }
          ]
        }
      ]
    },
    options: {
      responsive: false,
      animation: false,
      parsing: false,
      scales: { x: { type: 'linear', min: 0, max: 10_000 }, y: { type: 'linear' }, y1: { type: 'linear' } }
    }
  });
}

class FakeWorker {
  readonly sent: { message: ToWorker; transfer: Transferable[] }[] = [];
  onmessage: ((event: MessageEvent<FromWorker>) => void) | null = null;
  terminated = false;
  postMessage(message: ToWorker, transfer: Transferable[] = []): void {
    this.sent.push({ message, transfer });
  }
  terminate(): void {
    this.terminated = true;
  }
  reply(data: FromWorker): void {
    this.onmessage?.({ data } as MessageEvent<FromWorker>);
  }
  views() {
    return this.sent.map(({ message }) => message).filter((message) => message.type === 'view');
  }
}

describe('saved layer (main thread)', () => {
  let chart: Chart<'line', { x: number; y: number }[]>;

  beforeEach(() => {
    chart = lineChart();
  });

  afterEach(() => {
    // destroy() lets go of the canvas
    const { canvas } = chart;
    chart.destroy();
    canvas.remove();
  });

  describe('readView', () => {
    it("maps values to the live chart's pixels exactly as its scales do", () => {
      const view = readView(chart);
      const { left, right, top, bottom } = view.area;
      const toPixelX = (x: number) => left + ((x - view.x.min) / (view.x.max - view.x.min)) * (right - left);
      const toPixelY = (y: number, key: string) => {
        const { min, max } = view.series[key];
        return bottom - ((y - min) / (max - min)) * (bottom - top);
      };

      expect(toPixelX(2_345)).toBeCloseTo(chart.scales['x'].getPixelForValue(2_345), 6);
      expect(toPixelY(3.3, 'A 0')).toBeCloseTo(chart.scales['y'].getPixelForValue(3.3), 6);
      expect(toPixelY(250, 'B 0')).toBeCloseTo(chart.scales['y1'].getPixelForValue(250), 6);
    });

    it("carries each series' color and legend visibility, the canvas size, and the shared axis as a fallback", () => {
      chart.setDatasetVisibility(1, false);
      chart.update('none');

      const view = readView(chart);

      expect(view.series['A 0']).toMatchObject({ color: '#008FFB', hidden: false });
      expect(view.series['B 0']).toMatchObject({ color: '#00E396', hidden: true });
      expect([view.width, view.height, view.dpr]).toEqual([chart.canvas.width, chart.canvas.height, 1]);
      expect(view.fallback).toEqual({ min: chart.scales['y'].min, max: chart.scales['y'].max });
    });
  });

  describe('createSavedLayer (the message protocol, main side)', () => {
    let worker: FakeWorker;
    let canvas: HTMLCanvasElement;
    let clock: number;
    const offscreen = {} as OffscreenCanvas;

    function create(callbacks: Partial<Parameters<typeof createSavedLayer>[1]> = {}) {
      return createSavedLayer(
        canvas,
        { onExtents: () => undefined, onDrawn: () => undefined, ...callbacks },
        { makeWorker: () => worker as unknown as Worker, now: () => clock }
      );
    }

    beforeEach(() => {
      worker = new FakeWorker();
      canvas = document.createElement('canvas');
      canvas.transferControlToOffscreen = () => offscreen;
      clock = 0;
    });

    it('hands its canvas to the worker', () => {
      create();

      expect(worker.sent[0]).toEqual({ message: { type: 'init', canvas: offscreen }, transfer: [offscreen] });
    });

    it("transfers the saved series' buffers to the worker instead of copying them", () => {
      const layer = create();
      const series: SavedSeries[] = [{ key: 'A 0', x: new Float64Array(4), y: new Float32Array(4) }];

      layer.setSeries(series);

      const [, sent] = worker.sent;
      expect(sent.message).toEqual({ type: 'series', series });
      expect(sent.transfer).toEqual([series[0].x.buffer, series[0].y.buffer]);
    });

    it("posts the live chart's view when it changes, and only then, sizing its canvas like the live one", () => {
      const layer = create();

      layer.follow(chart);
      layer.follow(chart);
      chart.options.scales!['x']!.min = 5_000;
      chart.update('none');
      layer.follow(chart);

      const views = worker.views();
      expect(views.map((message) => message.seq)).toEqual([1, 2]);
      expect(views.map((message) => message.view.x.min)).toEqual([0, 5_000]);
      expect([canvas.style.width, canvas.style.height]).toEqual([`${chart.width}px`, `${chart.height}px`]);
    });

    it('posts the view again after new series, though the chart has not moved', () => {
      const layer = create();

      layer.follow(chart);
      layer.setSeries([]);
      layer.follow(chart);

      expect(worker.views()).toHaveLength(2);
    });

    it("passes on the saved series' value ranges for the y-axes", () => {
      const onExtents = vi.fn();
      create({ onExtents });

      worker.reply({ type: 'extents', extents: { 'A 0': { min: -1, max: 9 } } });

      expect(onExtents).toHaveBeenCalledWith(new Map([['A 0', { min: -1, max: 9 }]]));
    });

    it('reports each draw with how long after each view it covers that view landed', () => {
      const drawn: SavedLayerDrawn[] = [];
      const layer = create({ onDrawn: (event) => drawn.push(event) });

      clock = 100;
      layer.follow(chart);
      clock = 110;
      chart.options.scales!['x']!.min = 5_000;
      chart.update('none');
      layer.follow(chart);
      worker.reply({ type: 'drawn', seq: 2, drawnAt: 125, drawMs: 4, scriptMs: 1 });
      // A late report for a view already covered changes nothing
      worker.reply({ type: 'drawn', seq: 1, drawnAt: 130, drawMs: 4, scriptMs: 1 });

      expect(drawn).toEqual([
        { drawMs: 4, scriptMs: 1, lagsMs: [25, 15] },
        { drawMs: 4, scriptMs: 1, lagsMs: [] }
      ]);
    });

    it('stops its worker when destroyed', () => {
      create().destroy();

      expect(worker.terminated).toBe(true);
    });
  });
});
