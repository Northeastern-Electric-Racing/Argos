import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import { Chart, type Plugin } from 'chart.js';
import { BaseChartDirective } from 'ng2-charts';
import { By } from '@angular/platform-browser';
import CustomGraphComponent from './graph.component';
import { formatTooltipDate, formatTooltipTime, nearestIndex } from './graph-chart.utils';
import { SavedSeries } from './saved-chart.utils';
import { GraphData, ObservableGraphInfo } from 'src/utils/types.utils';

type GraphConfig = ReturnType<CustomGraphComponent['graphConfig']>;

const BASE_CONFIG: GraphConfig = { maxPoints: 1000, yMin: null, yMax: null, rangeMode: 'time', timeRangeMs: 10_000 };

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

const topic = (label: string, points: GraphData[]): ObservableGraphInfo => ({
  label,
  updates: new BehaviorSubject<GraphData[][]>([points])
});

/** The chart box's size; jsdom does no layout, so the spec supplies it (see beforeEach). */
const CHART_SIZE = { width: 600, height: 300 };

describe('CustomGraphComponent (Chart.js)', () => {
  let fixture: ComponentFixture<CustomGraphComponent>;

  beforeEach(() => {
    // Chart.js sizes the canvas to its container's getBoundingClientRect(), which is 0 x 0 in jsdom. A 0 px wide
    // chart has no room for x ticks, and decimates any series of more than 4 x 0 points down to its first one.
    // The container is the canvas's parent (the template styles it with utilities, so it has no class to find).
    const layout = Element.prototype.getBoundingClientRect;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return this.querySelector(':scope > canvas') !== null
        ? new DOMRect(0, 0, CHART_SIZE.width, CHART_SIZE.height)
        : layout.call(this);
    });
  });

  async function render(inputs: Partial<Record<string, unknown>>): Promise<Chart> {
    fixture = TestBed.createComponent(CustomGraphComponent);
    document.body.appendChild(fixture.nativeElement as HTMLElement);
    fixture.componentRef.setInput('graphConfig', BASE_CONFIG);
    for (const [name, value] of Object.entries(inputs)) {
      fixture.componentRef.setInput(name, value);
    }
    fixture.detectChanges();
    await settle();
    return chart();
  }

  async function settle(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    await nextFrame();
    // The frame's chart sync updates signals the template reads (hasData)
    fixture.detectChanges();
  }

  function chart(): Chart {
    return fixture.debugElement.query(By.directive(BaseChartDirective)).injector.get(BaseChartDirective).chart!;
  }

  afterEach(() => {
    fixture?.destroy();
    vi.unstubAllGlobals();
  });

  it('draws one line per topic value with its points', async () => {
    const c = await render({
      valuesSubject: [
        topic('BMS/Pack/Voltage', [
          { x: 1000, y: 400 },
          { x: 2000, y: 401 }
        ])
      ]
    });

    expect(c.data.datasets.map((d) => d.label)).toEqual(['BMS/Pack/Voltage 0']);
    expect(c.data.datasets[0].data).toEqual([
      { x: 1000, y: 400 },
      { x: 2000, y: 401 }
    ]);
  });

  it('adds new live points to the existing line without replacing it', async () => {
    const voltage = topic('BMS/Pack/Voltage', [{ x: 1000, y: 400 }]);
    const c = await render({ valuesSubject: [voltage], realTime: true });
    const [datasetBefore] = c.data.datasets;

    voltage.updates.next([[{ x: 2000, y: 402 }]]);
    await settle();

    expect(c.data.datasets[0]).toBe(datasetBefore);
    expect(c.data.datasets[0].data.length).toBe(2);
  });

  it('keeps out-of-order points sorted by time', async () => {
    const voltage = topic('V', [{ x: 1000, y: 1 }]);
    const c = await render({ valuesSubject: [voltage] });

    voltage.updates.next([[{ x: 3000, y: 3 }]]);
    voltage.updates.next([[{ x: 2000, y: 2 }]]);
    await settle();

    expect((c.data.datasets[0].data as GraphData[]).map((p) => p.x)).toEqual([1000, 2000, 3000]);
  });

  it('gives each topic its own y-axis when multi-axis is on, and prunes it on deselect (#630)', async () => {
    const voltage = topic('BMS/Pack/Voltage', [{ x: 1000, y: 400 }]);
    const current = topic('BMS/Pack/Current', [{ x: 1000, y: 20 }]);
    const c = await render({ valuesSubject: [voltage, current], showMultipleYAxes: true });

    expect(Object.keys(c.scales).sort()).toEqual(['x', 'y', 'y1']);
    expect(c.data.datasets.map((d) => (d as { yAxisID?: string }).yAxisID)).toEqual(['y', 'y1']);

    fixture.componentRef.setInput('valuesSubject', [voltage]);
    await settle();

    expect(Object.keys(c.scales).sort()).toEqual(['x', 'y']);
  });

  it('shows only the configured time window in real-time mode, ending at the latest point', async () => {
    const c = await render({
      valuesSubject: [
        topic('V', [
          { x: 1_234, y: 1 },
          { x: 31_234, y: 2 }
        ])
      ],
      realTime: true
    });

    // Not rounded out to a "nice" tick: the live edge sits at the right edge, as with ApexCharts' range
    expect(c.scales['x'].min).toBe(31_234 - BASE_CONFIG.timeRangeMs);
    expect(c.scales['x'].max).toBe(31_234);
  });

  it('fits all data in historical mode, without padding out to nice ticks', async () => {
    const c = await render({
      valuesSubject: [
        topic('V', [
          { x: 1_234, y: 1 },
          { x: 28_765, y: 2 }
        ])
      ]
    });

    expect(c.scales['x'].min).toBe(1_234);
    expect(c.scales['x'].max).toBe(28_765);
  });

  it('keeps a usable x-axis around a single point', async () => {
    const c = await render({ valuesSubject: [topic('V', [{ x: 1_792_000_000_000, y: 1 }])] });

    const spanMs = c.scales['x'].max - c.scales['x'].min;
    expect(spanMs).toBeGreaterThan(0);
    expect(spanMs).toBeLessThan(60_000);
  });

  it('puts x-axis ticks on whole hours across a multi-day run, midnights included', async () => {
    const start = new Date(2026, 9, 16, 12, 7, 31, 250).getTime();
    const c = await render({
      valuesSubject: [
        topic('V', [
          { x: start, y: 1 },
          { x: start + 50 * 60 * 60 * 1000, y: 2 }
        ])
      ]
    });

    const ticks = c.scales['x'].ticks.map((t) => t.value);
    expect(ticks.length).toBeGreaterThan(1);
    expect(ticks.filter((v) => v % 1000 !== 0 || new Date(v).getMinutes() !== 0)).toEqual([]);
    expect(ticks).toContain(new Date(2026, 9, 17).getTime());
  });

  it('applies the configured y-limits', async () => {
    const c = await render({ valuesSubject: [topic('V', [{ x: 0, y: 1 }])] });

    fixture.componentRef.setInput('graphConfig', { ...BASE_CONFIG, yMin: -10, yMax: 50 });
    await settle();

    expect(c.scales['y'].min).toBe(-10);
    expect(c.scales['y'].max).toBe(50);
  });

  it('marks each local midnight as a major x tick, which gets the day-boundary grid line', async () => {
    const start = new Date(2026, 0, 1, 12).getTime();
    const c = await render({
      valuesSubject: [
        topic('V', [
          { x: start, y: 1 },
          { x: start + 35 * 60 * 60 * 1000, y: 2 }
        ])
      ]
    });

    const majors = c.scales['x'].ticks.filter((t) => t.major).map((t) => t.value);
    expect(majors).toEqual([new Date(2026, 0, 2).getTime()]);
  });

  it('empties the chart when the graph is cleared', async () => {
    const c = await render({ valuesSubject: [topic('V', [{ x: 0, y: 1 }])] });

    fixture.componentRef.setInput('clearGraph', 1);
    await settle();

    expect(c.data.datasets.length).toBe(0);
  });

  it('stops following the live window while zoomed, and resumes on reset', async () => {
    const voltage = topic('V', [
      { x: 0, y: 1 },
      { x: 30_000, y: 2 }
    ]);
    const c = await render({ valuesSubject: [voltage], realTime: true });

    c.zoomScale('x', { min: 5_000, max: 6_000 }, 'none');
    voltage.updates.next([[{ x: 40_000, y: 3 }]]);
    await settle();
    expect(c.scales['x'].min).toBe(5_000);

    fixture.componentInstance.resetZoom();
    await settle();
    expect(fixture.componentInstance.zoomed()).toBe(false);
    expect(c.scales['x'].min).toBe(40_000 - BASE_CONFIG.timeRangeMs);
  });

  describe('zoom and pan gestures in live mode', () => {
    const liveTopic = () =>
      topic('V', [
        { x: 0, y: 1 },
        { x: 30_000, y: 2 }
      ]);

    it('holds a ctrl-wheel zoom as live points arrive, before the zoom completes', async () => {
      const voltage = liveTopic();
      const c = await render({ valuesSubject: [voltage], realTime: true });

      c.canvas.dispatchEvent(
        new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, clientX: 300, clientY: 150, cancelable: true })
      );
      const { min, max } = c.scales['x'];
      expect(max - min).toBeLessThan(BASE_CONFIG.timeRangeMs);
      voltage.updates.next([[{ x: 31_000, y: 3 }]]);
      await settle();

      expect(fixture.componentInstance.zoomed()).toBe(true);
      expect(c.scales['x'].min).toBe(min);
      expect(c.scales['x'].max).toBe(max);
    });

    it('holds a shift-drag pan as live points arrive mid-gesture', async () => {
      const voltage = liveTopic();
      const c = await render({ valuesSubject: [voltage], realTime: true });

      c.options.plugins!.zoom!.pan!.onPanStart!({ chart: c, event: {} as never, point: { x: 300, y: 150 } });
      c.pan({ x: 100 }, undefined, 'none');
      const { min, max } = c.scales['x'];
      expect(max).toBeLessThan(30_000);
      voltage.updates.next([[{ x: 31_000, y: 3 }]]);
      await settle();

      expect(fixture.componentInstance.zoomed()).toBe(true);
      expect(c.scales['x'].min).toBe(min);
      expect(c.scales['x'].max).toBe(max);
    });

    it('zooms a drag to the times under the box, even when live points arrive mid-drag', async () => {
      const voltage = liveTopic();
      const c = await render({ valuesSubject: [voltage], realTime: true });
      const y = c.chartArea.top + 50;
      const [from, to] = [c.chartArea.left + 100, c.chartArea.left + 300];
      const expected = [from, to].map((px) => c.scales['x'].getValueForPixel(px)!);

      c.canvas.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: from, clientY: y, bubbles: true }));
      document.dispatchEvent(new MouseEvent('mousemove', { clientX: to, clientY: y }));
      voltage.updates.next([[{ x: 35_000, y: 3 }]]);
      await settle();
      document.dispatchEvent(new MouseEvent('mouseup', { clientX: to, clientY: y }));
      await settle();

      expect(fixture.componentInstance.zoomed()).toBe(true);
      expect(c.scales['x'].min).toBeCloseTo(expected[0], -1);
      expect(c.scales['x'].max).toBeCloseTo(expected[1], -1);
    });
  });

  it('drops the zoom when the data resets, fitting the new data', async () => {
    const c = await render({
      valuesSubject: [
        topic('V', [
          { x: 0, y: 1 },
          { x: 30_000, y: 2 }
        ])
      ]
    });
    c.zoomScale('x', { min: 5_000, max: 6_000 }, 'none');

    fixture.componentRef.setInput('valuesSubject', [
      topic('W', [
        { x: 100_000, y: 1 },
        { x: 160_000, y: 2 }
      ])
    ]);
    await settle();

    expect(fixture.componentInstance.zoomed()).toBe(false);
    expect(c.scales['x'].min).toBe(100_000);
    expect(c.scales['x'].max).toBe(160_000);
  });

  function toolbarButton(label: string): HTMLButtonElement {
    const buttons = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button'));
    return buttons.find((b) => b.textContent!.trim() === label)!;
  }

  it('zooms in and back out from the toolbar', async () => {
    const c = await render({
      valuesSubject: [
        topic('V', [
          { x: 0, y: 1 },
          { x: 40_000, y: 2 }
        ])
      ]
    });
    expect(toolbarButton('Reset Zoom').disabled).toBe(true);
    expect(toolbarButton('Zoom Out').disabled).toBe(true);

    toolbarButton('Zoom In').click();
    await settle();

    expect(fixture.componentInstance.zoomed()).toBe(true);
    expect(c.scales['x'].max - c.scales['x'].min).toBeCloseTo(32_000, 6);
    expect(toolbarButton('Reset Zoom').disabled).toBe(false);

    toolbarButton('Zoom Out').click();
    await settle();

    // Zoom Out undoes Zoom In exactly, but stays zoomed (live windowing still paused)
    expect(c.scales['x'].max - c.scales['x'].min).toBeCloseTo(40_000, 6);
    expect(fixture.componentInstance.zoomed()).toBe(true);

    toolbarButton('Reset Zoom').click();
    await settle();

    expect(fixture.componentInstance.zoomed()).toBe(false);
    expect(c.scales['x'].max - c.scales['x'].min).toBe(40_000);
  });

  it('saves the chart as a PNG from the toolbar', async () => {
    await render({ valuesSubject: [topic('V', [{ x: 0, y: 1 }])] });
    const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    toolbarButton('Save PNG').click();

    expect(download).toHaveBeenCalledTimes(1);
    const saved = download.mock.contexts.at(-1) as unknown as HTMLAnchorElement;
    expect(saved.download).toMatch(/\.png$/);
    expect(saved.href).toMatch(/^data:image\/png/);
  });

  it('downloads the series shown as CSV from the toolbar, leaving out those hidden from the legend', async () => {
    const c = await render({
      valuesSubject: [topic('V', [{ x: 0, y: 1 }]), topic('I', [{ x: 0, y: 2 }]), topic('T', [{ x: 0, y: 3 }])]
    });
    c.setDatasetVisibility(1, false);
    c.update('none');
    const blobs: Blob[] = [];
    vi.stubGlobal(
      'URL',
      class extends URL {
        static override createObjectURL = (blob: Blob) => (blobs.push(blob), 'blob:graph');
        static override revokeObjectURL = vi.fn();
      }
    );
    const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    toolbarButton('Save CSV').click();

    expect(download).toHaveBeenCalledTimes(1);
    const saved = download.mock.contexts.at(-1) as unknown as HTMLAnchorElement;
    expect(saved.download).toMatch(/\.csv$/);
    expect(blobs[0].type).toBe('text/csv');
    expect((await blobs[0].text()).split('\r\n')[0]).toBe('time,V,T');
    await new Promise((resolve) => setTimeout(resolve));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:graph');
  });

  // The message overlays the chart box, after the canvas
  const emptyMessage = () => (fixture.nativeElement as HTMLElement).querySelector('canvas ~ p')?.textContent?.trim();

  it('asks for a topic, instead of drawing epoch-zero axes, when none is selected', async () => {
    await render({ valuesSubject: [] });

    expect(emptyMessage()).toBe('Select a topic to graph');
    expect(toolbarButton('Zoom In').disabled).toBe(true);
    expect(toolbarButton('Save PNG').disabled).toBe(true);
    expect(toolbarButton('Save CSV').disabled).toBe(true);
  });

  it('says it is waiting until a selected topic has points, then draws them', async () => {
    const voltage = topic('V', []);
    await render({ valuesSubject: [voltage], realTime: true });
    expect(emptyMessage()).toBe('Waiting for data');

    voltage.updates.next([[{ x: 1000, y: 1 }]]);
    await settle();

    expect(emptyMessage()).toBeUndefined();
  });

  it('ignores a drag-zoom on an empty chart, so arriving data is not hidden behind it', async () => {
    const voltage = topic('V', []);
    const c = await render({ valuesSubject: [voltage], realTime: true });

    c.options.plugins!.zoom!.zoom!.onZoom!({ chart: c, trigger: 'drag' });
    voltage.updates.next([[{ x: 1000, y: 1 }]]);
    await settle();

    expect(fixture.componentInstance.zoomed()).toBe(false);
  });

  it('ignores incoming points while paused, and holds the paused window still', async () => {
    const voltage = topic('V', [
      { x: 25_000, y: 1 },
      { x: 30_000, y: 2 }
    ]);
    const c = await render({ valuesSubject: [voltage], realTime: true });

    fixture.componentRef.setInput('isPaused', true);
    await settle();
    const { min, max } = c.scales['x'];
    voltage.updates.next([[{ x: 31_000, y: 2 }]]);
    fixture.componentRef.setInput('showMultipleYAxes', true);
    await settle();

    expect(c.data.datasets[0].data.length).toBe(2);
    expect(c.scales['x'].min).toBe(min);
    expect(c.scales['x'].max).toBe(max);
  });

  it('empties the chart when the graph is cleared while paused', async () => {
    const c = await render({ valuesSubject: [topic('V', [{ x: 0, y: 1 }])], realTime: true });
    fixture.componentRef.setInput('isPaused', true);
    await settle();

    fixture.componentRef.setInput('clearGraph', 1);
    await settle();

    expect(c.data.datasets.length).toBe(0);
    expect(emptyMessage()).toBe('Waiting for data');
  });

  it('drops the zoom on pause and shows the latest live window', async () => {
    const voltage = topic('V', [
      { x: 0, y: 1 },
      { x: 30_000, y: 2 }
    ]);
    const c = await render({ valuesSubject: [voltage], realTime: true });
    c.zoomScale('x', { min: 5_000, max: 6_000 }, 'none');
    voltage.updates.next([[{ x: 40_000, y: 3 }]]);
    await settle();

    fixture.componentRef.setInput('isPaused', true);
    await settle();

    expect(fixture.componentInstance.zoomed()).toBe(false);
    expect(c.scales['x'].min).toBe(40_000 - BASE_CONFIG.timeRangeMs);
    expect(c.scales['x'].max).toBe(40_000);
  });

  it('keeps the x-axis and shared y-axis when every series is hidden from the legend', async () => {
    const c = await render({ valuesSubject: [topic('V', [{ x: 0, y: 1 }])], realTime: true });

    c.setDatasetVisibility(0, false);
    c.update('none');

    expect(c.scales['x'].options.display).toBe(true);
    expect(c.scales['y'].options.display).toBe(true);
  });

  describe('hover', () => {
    /** Moves the pointer to a time and y pixel on the plot; Chart.js handles pointer moves once per frame. */
    async function hover(c: Chart, time: number, y = 100): Promise<void> {
      const x = c.scales['x'].getPixelForValue(time);
      c.canvas.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y, bubbles: true }));
      await settle();
    }

    const tooltipRows = (c: Chart) => c.tooltip!.body.flatMap(({ lines }) => lines);

    /** Centres of the filled circles of the hover dot's radius drawn since the last clear (tooltip swatches too). */
    function hoverDots(c: Chart): { x: number; y: number }[] {
      const ctx = c.ctx as unknown as { __getDrawCalls(): { type: string; props: { path?: DrawEvent[] } }[] };
      type DrawEvent = { type: string; props: { x: number; y: number; radius: number } };
      return ctx
        .__getDrawCalls()
        .filter(({ type }) => type === 'fill')
        .flatMap(({ props }) => props.path ?? [])
        .filter(({ type, props }) => type === 'arc' && props.radius === 4)
        .map(({ props: { x, y } }) => ({ x: Math.round(x), y: Math.round(y) }));
    }

    /** Samples every second from `from` to `to` seconds after `t0`, all of value `y`. */
    const everySecond = (from: number, to: number, y: number, t0 = 0): GraphData[] =>
      Array.from({ length: to - from + 1 }, (_, i) => ({ x: t0 + (from + i) * 1000, y }));
    const pixelOf = (c: Chart, { x, y }: GraphData) => ({
      x: Math.round(c.scales['x'].getPixelForValue(x)),
      y: Math.round(c.scales['y'].getPixelForValue(y))
    });

    it("shows each series' nearest real sample, with its dot on that sample", async () => {
      const c = await render({
        valuesSubject: [
          topic('V', [
            { x: 0, y: 0 },
            { x: 10_000, y: 10 },
            { x: 20_000, y: 0 }
          ])
        ]
      });
      (c.ctx as unknown as { __clearDrawCalls(): void }).__clearDrawCalls();

      await hover(c, 7_500);

      expect(tooltipRows(c)).toEqual([`V 0: 10 (${formatTooltipTime(10_000, 20_000, false)})`]);
      expect(c.tooltip!.title).toEqual([formatTooltipDate(10_000)]);
      expect(hoverDots(c)).toContainEqual(pixelOf(c, { x: 10_000, y: 10 }));
    });

    it('shows real samples of a decimated series, with their dots on the drawn line', async () => {
      // More points than Chart.js draws across the plot's width, so min-max decimation thins what it draws
      const noisy = Array.from({ length: 6_000 }, (_, i) => ({ x: i * 10, y: Math.round(Math.sin(i * 1.7) * 1000) }));
      const c = await render({ valuesSubject: [topic('Noisy', noisy)] });
      expect(c.data.datasets[0].data.length).toBeLessThan(noisy.length);

      for (const time of [12_345, 33_333, 50_005]) {
        (c.ctx as unknown as { __clearDrawCalls(): void }).__clearDrawCalls();
        await hover(c, time);
        const { x } = c.scales;
        const shown = noisy[nearestIndex(noisy, x.getValueForPixel(Math.round(x.getPixelForValue(time)))!)];

        expect(tooltipRows(c)).toEqual([
          `Noisy 0: ${shown.y.toLocaleString('en-US')} (${formatTooltipTime(shown.x, 20_000, false)})`
        ]);
        expect(hoverDots(c)).toContainEqual(pixelOf(c, shown));
      }
    });

    it('leaves out a series when the pointer is in a gap in it, or well past its first or last sample', async () => {
      const t0 = new Date(2026, 9, 17, 13, 50, 0).getTime();
      const c = await render({
        valuesSubject: [
          topic('Long', everySecond(0, 20, 1, t0)),
          topic('Early', everySecond(0, 5, 2, t0)),
          topic('Late', everySecond(15, 20, 3, t0)),
          topic('Gappy', [...everySecond(0, 4, 4, t0), ...everySecond(16, 20, 4, t0)])
        ]
      });

      await hover(c, t0 + 10_000);
      expect(tooltipRows(c)).toEqual(['Long 0: 1 (13:50:10)']);

      // Within two sample periods of Early's last sample and of Gappy's first stretch
      await hover(c, t0 + 5_800);
      expect(tooltipRows(c)).toEqual(['Long 0: 1 (13:50:06)', 'Early 0: 2 (13:50:05)', 'Gappy 0: 4 (13:50:04)']);
    });

    it("titles the tooltip with the nearest sample's date, and gives every row its own time", async () => {
      const t0 = new Date(2026, 9, 17, 13, 50, 0).getTime();
      // A samples on whole seconds, B 700 ms later
      const c = await render({
        valuesSubject: [topic('A', everySecond(0, 20, 1, t0)), topic('B', everySecond(0, 20, 2, t0 + 700))]
      });

      // Nearest samples: A at :02 (200 ms off), B at :01.700 (100 ms off)
      await hover(c, t0 + 1_800);
      expect(c.tooltip!.title).toEqual(['10/17/2026']);
      expect(tooltipRows(c)).toEqual(['A 0: 1 (13:50:02)', 'B 0: 2 (13:50:01)']);

      // Nearest samples: A at :05 and B at :05.700, both 13:50:05 to the second
      await hover(c, t0 + 5_300);
      expect(c.tooltip!.title).toEqual(['10/17/2026']);
      expect(tooltipRows(c)).toEqual(['A 0: 1 (13:50:05)', 'B 0: 2 (13:50:05)']);
    });

    it("keeps the date of a row taken on another day than the title's", async () => {
      const midnight = new Date(2026, 9, 18, 0, 0, 0).getTime();
      const c = await render({
        valuesSubject: [
          topic('A', [
            { x: midnight - 3_000, y: 1 },
            { x: midnight - 1_000, y: 1 }
          ]),
          topic('B', [
            { x: midnight + 500, y: 2 },
            { x: midnight + 3_000, y: 2 }
          ])
        ]
      });

      // A's nearest sample is 23:59:59 on the 17th, B's 00:00:00.500 on the 18th, the nearest to the pointer
      await hover(c, midnight - 100);
      expect(c.tooltip!.title).toEqual(['10/18/2026']);
      expect(tooltipRows(c)[0]).toMatch(/^A 0: 1 \(10\/17\/2026, 23:59:59/);
      expect(tooltipRows(c)[1]).toMatch(/^B 0: 2 \(00:00:00/);
    });

    it('flips the tooltip at the right edge by the size of what it now shows', async () => {
      const wide = 'W'.repeat(120);
      const c = await render({
        valuesSubject: [
          topic('V', [
            { x: 0, y: 1 },
            { x: 20_000, y: 1 }
          ]),
          topic(wide, [
            { x: 15_000, y: 2 },
            { x: 20_000, y: 2 }
          ])
        ]
      });
      await hover(c, 2_000);
      expect(tooltipRows(c)).toEqual([`V 0: 1 (${formatTooltipTime(0, 20_000, false)})`]);

      // Room for the narrow tooltip on the cursor's right, but not for the wide one that now shows
      const time = c.scales['x'].getValueForPixel(c.chartArea.right - 60)!;
      await hover(c, time);

      const tooltip = c.tooltip!;
      expect(tooltipRows(c).length).toBe(2);
      expect(tooltip.xAlign).toBe('right');
      expect(tooltip.x + tooltip.width).toBeLessThanOrEqual(c.chartArea.right);
    });
  });

  it('hides the axes while there is no data', async () => {
    const c = await render({ valuesSubject: [topic('V', [])], realTime: true });

    expect(c.scales['x'].options.display).toBe(false);
    expect(c.scales['y'].options.display).toBe(false);
  });

  describe('saved chart', () => {
    const saved = (key: string, points: [number, number][]): SavedSeries => ({
      key,
      times: Float64Array.from(points, ([x]) => x),
      values: Float64Array.from(points, ([, y]) => y)
    });
    const X_WINDOW = { min: 0, max: 100_000 };
    const SAVED_POINTS: [number, number][] = [
      [0, 50],
      [50_000, -50],
      [100_000, 0]
    ];
    const SAVED = [saved('V 0', SAVED_POINTS)];

    /** Runs the work waiting for the browser to be idle, up to `times` callbacks of it. */
    let runIdle: (times?: number) => void;
    /** Reads of canvases' boxes, each of which makes a browser lay the page out. */
    let boxReads: number;
    /** How far right of where they were put the saved tiles are laid out, as broken CSS might. */
    let layoutShift: number;

    beforeEach(() => {
      const queue: (() => void)[] = [];
      vi.stubGlobal('requestIdleCallback', (work: () => void) => queue.push(work));
      vi.stubGlobal('cancelIdleCallback', () => queue.splice(0));
      runIdle = (times = 100) => {
        for (; times > 0 && queue.length; times--) queue.shift()!();
      };
      // Lays the canvases out as a browser would, from their inline sizes and transforms
      boxReads = 0;
      layoutShift = 0;
      const { width, height } = CHART_SIZE;
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        if (this instanceof HTMLCanvasElement) {
          boxReads++;
          const size = { width: parseFloat(this.style.width), height: parseFloat(this.style.height) };
          if (!this.closest('[data-layer="saved"]')) return new DOMRect(0, 0, size.width, size.height);
          const { x, y, scaleX, scaleY } = placed(this);
          return new DOMRect(x + layoutShift, y, size.width * scaleX, size.height * scaleY);
        }
        return this.querySelector(':scope > canvas') !== null ? new DOMRect(0, 0, width, height) : new DOMRect();
      });
    });

    const savedLayer = () => (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('[data-layer="saved"]');
    /** A tile's scale and place on the live canvas, from its styles. */
    function placed(canvas: HTMLCanvasElement) {
      const [, name, args] = /^(\w+)\((.*)\)$/.exec(canvas.style.transform) ?? [];
      const numbers = args?.split(',').map(parseFloat) ?? [];
      const [scaleX, , , scaleY, x, y] = name === 'matrix' ? numbers : [1, 0, 0, 1, numbers[0], 0];
      return { x: x + parseFloat(canvas.parentElement!.style.left), y, scaleX, scaleY };
    }
    /** The saved tiles on show, from the left. */
    const tiles = () =>
      Array.from(savedLayer()?.querySelectorAll('canvas') ?? [])
        .filter((canvas) => canvas.style.visibility !== 'hidden' && savedLayer()!.style.visibility !== 'hidden')
        .map((canvas) => ({ canvas, chart: Chart.getChart(canvas) as unknown as Chart<'line'>, ...placed(canvas) }))
        .sort((a, b) => a.x - b.x);
    /** The pixel a saved time and value is drawn at, by the tile that time is in; undefined where no tile shows it. */
    function drawnAt(time: number, value: number, axisId = 'y') {
      const tile = tiles().find(({ chart: { scales } }) => time >= scales['x'].min && time <= scales['x'].max);
      if (!tile) return undefined;
      const { chart: drawn, x, y, scaleX, scaleY } = tile;
      return {
        x: x + scaleX * drawn.scales['x'].getPixelForValue(time),
        y: y + scaleY * drawn.scales[axisId].getPixelForValue(value)
      };
    }
    const expectWindow = (c: Chart, min: number, max: number) => {
      expect(c.scales['x'].min).toBeCloseTo(min, 3);
      expect(c.scales['x'].max).toBeCloseTo(max, 3);
    };
    /**
     * Saved values all over the view land on the live chart's pixels for them: exactly along y, and along x to the half
     * pixel a sliding tile is rounded by. `offsetMs` is how much later the live chart shows a saved time.
     */
    const expectInLine = (live: Chart, { axisId = 'y', offsetMs = 0 } = {}) => {
      const { x, [axisId]: y } = live.scales;
      for (let i = 0; i <= 20; i++) {
        const time = x.min + ((x.max - x.min) * i) / 20;
        const value = y.min + ((y.max - y.min) * i) / 20;
        const at = drawnAt(time - offsetMs, value, axisId);
        if (!at) throw new Error(`nothing is drawn at ${time}`);
        expect(Math.abs(at.x - x.getPixelForValue(time))).toBeLessThanOrEqual(0.5 + 1e-3);
        expect(at.y).toBeCloseTo(y.getPixelForValue(value), 6);
      }
    };

    async function renderOverlay(voltage = topic('V', [{ x: 1_000, y: 1 }]), savedGraph = SAVED) {
      const drawn = vi.fn();
      const c = await render({ valuesSubject: [voltage], realTime: true, xWindow: X_WINDOW, savedGraph });
      fixture.componentInstance.savedChartDrawn.subscribe(drawn);
      return { c, voltage, drawn };
    }

    it('leaves the graph as it was without a saved graph', async () => {
      await render({ valuesSubject: [topic('V', [{ x: 1_000, y: 1 }])], realTime: true });

      expect(savedLayer()).toBeNull();
    });

    it('draws in tiles side by side over the plot, clipped to it, under the live canvas', async () => {
      const { c } = await renderOverlay();
      const { left, right } = c.chartArea;

      const drawn = tiles();
      expect(drawn[0].x).toBeLessThanOrEqual(left);
      expect(drawn.at(-1)!.x + drawn.at(-1)!.chart.width).toBeGreaterThanOrEqual(right);
      drawn.slice(1).forEach(({ x }, i) => expect(x).toBe(drawn[i].x + drawn[i].chart.width));
      expect(drawn.every(({ chart: tile }) => tile.height === c.height)).toBe(true);
      const box = savedLayer()!.style;
      expect(parseFloat(box.left)).toBeCloseTo(left, 0);
      expect(parseFloat(box.left) + parseFloat(box.width)).toBeCloseTo(right, 0);
      // Earlier in the box, so the live canvas, positioned too, paints over it
      expect(savedLayer()!.compareDocumentPosition(c.canvas) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('shows no axes, legend or tooltip of its own, and leaves every gesture to the live chart', async () => {
      await renderOverlay();

      for (const { chart: tile } of tiles()) {
        expect(Object.values(tile.scales).every((scale) => scale.options.display === false)).toBe(true);
        expect(tile.legend).toBeUndefined();
        expect(tile.tooltip).toBeUndefined();
        expect(tile.options.events).toEqual([]);
      }
    });

    it('draws each saved series in its live series color, fainter and thinner', async () => {
      const { c } = await renderOverlay();
      const [{ chart: tile }] = tiles();
      const [line] = tile.data.datasets;

      expect(line.borderColor).toBe(`${c.data.datasets[0].borderColor as string}99`);
      expect(line.borderWidth ?? tile.options.elements?.line?.borderWidth).toBe(1);
    });

    it('spans the given x window, so live lines grow from its left', async () => {
      const { c } = await renderOverlay();

      expect([c.scales['x'].min, c.scales['x'].max]).toEqual([X_WINDOW.min, X_WINDOW.max]);
    });

    it('zooms about a given time, such as the saved graph start the live lines grow from, keeping it in view', async () => {
      const { c } = await renderOverlay();

      fixture.componentInstance.zoomBy(1.5, X_WINDOW.min);

      expectWindow(c, X_WINDOW.min, 50_000);
    });

    it('fits the y-axis to the saved lines in view as well as the live ones', async () => {
      const { c } = await renderOverlay();

      expect(c.scales['y'].min).toBeLessThanOrEqual(-50);
      expect(c.scales['y'].max).toBeGreaterThanOrEqual(50);
    });

    it("lands its points on the live chart's pixels for them", async () => {
      const { c } = await renderOverlay();

      expectInLine(c);
      for (const [time, value] of SAVED_POINTS) {
        const at = drawnAt(time, value)!;
        expect(at.x).toBeCloseTo(c.scales['x'].getPixelForValue(time), 6);
        expect(at.y).toBeCloseTo(c.scales['y'].getPixelForValue(value), 6);
      }
    });

    it('is not redrawn on a live frame that leaves the scales alone', async () => {
      const { voltage, drawn } = await renderOverlay();

      voltage.updates.next([[{ x: 2_000, y: 3 }]]);
      await settle();
      voltage.updates.next([[{ x: 3_000, y: -4 }]]);
      await settle();
      runIdle();

      expect(drawn).not.toHaveBeenCalled();
    });

    it('stays in line with the live chart on zoom, pan and resize', async () => {
      const { c } = await renderOverlay();

      fixture.componentInstance.zoomBy(1.5);
      expectWindow(c, 25_000, 75_000);
      expectInLine(c);

      fixture.componentInstance.panBy(10_000);
      expectWindow(c, 35_000, 85_000);
      expectInLine(c);

      c.resize(500, 250);
      expectInLine(c);
      expect(tiles().every(({ chart: tile }) => tile.height === 250)).toBe(true);
    });

    it('is redrawn at once on a zoom past 2x, rather than stretched that far', async () => {
      const { c, drawn } = await renderOverlay();

      fixture.componentInstance.zoomBy(1.8);

      expectWindow(c, 40_000, 60_000);
      expect(drawn).toHaveBeenCalledTimes(1);
      expect(tiles().every(({ scaleX, scaleY }) => scaleX === 1 && scaleY === 1)).toBe(true);
    });

    it('stretches when a live point widens the y-axis and its labels, then is redrawn sharp', async () => {
      // The canvas mock measures all text as 0 px wide; give labels a width, so the plot area depends on them
      // (on the mock's own context class, which jsdom's global CanvasRenderingContext2D may not be)
      const context = document.createElement('canvas').getContext('2d')!;
      const measure = vi.spyOn(Object.getPrototypeOf(context) as CanvasRenderingContext2D, 'measureText');
      measure.mockImplementation((text: string) => ({ width: 7 * text.length }) as TextMetrics);
      try {
        const { c, voltage, drawn } = await renderOverlay();
        const { left } = c.chartArea;

        voltage.updates.next([[{ x: 2_000, y: -104.5 }]]);
        await settle();

        expect(c.chartArea.left).toBeGreaterThan(left);
        expect(drawn).not.toHaveBeenCalled();
        expect(tiles()[0].scaleX).not.toBe(1);
        expect(tiles()[0].scaleY).not.toBe(1);
        expectInLine(c);

        runIdle();

        expect(tiles().every(({ scaleX, scaleY }) => scaleX === 1 && scaleY === 1)).toBe(true);
        expectInLine(c);
      } finally {
        measure.mockRestore();
      }
    });

    it('holds a pan as live points arrive, and refits the y-axis to the saved lines in view', async () => {
      const { c, voltage } = await renderOverlay();

      fixture.componentInstance.zoomBy(1.5);
      fixture.componentInstance.panBy(25_000); // 50..100 s: the saved line runs from -50 up to 0
      voltage.updates.next([[{ x: 2_000, y: 3 }]]);
      await settle();

      expectWindow(c, 50_000, 100_000);
      expect(c.scales['y'].min).toBeLessThanOrEqual(-50);
      expect(c.scales['y'].max).toBeLessThan(50);
      expectInLine(c);
    });

    it('follows each saved line onto its live series axis with multiple y-axes', async () => {
      const current = topic('I', [{ x: 1_000, y: 1_000 }]);
      const c = await render({
        valuesSubject: [topic('V', [{ x: 1_000, y: 1 }]), current],
        realTime: true,
        showMultipleYAxes: true,
        xWindow: X_WINDOW,
        savedGraph: [
          SAVED[0],
          saved('I 0', [
            [0, 900],
            [100_000, 1_100]
          ])
        ]
      });

      expect(tiles()[0].chart.data.datasets.map(({ yAxisID }) => yAxisID)).toEqual(['y', 'y1']);
      expectInLine(c, { axisId: 'y' });
      expectInLine(c, { axisId: 'y1' });
    });

    it('hands each tile a few points per pixel column, not every sample', async () => {
      const n = 50_000;
      const points = Array.from({ length: n }, (_, i): [number, number] => [(i * X_WINDOW.max) / n, Math.sin(i)]);
      await renderOverlay(undefined, [saved('V 0', points)]);

      for (const { chart: tile } of tiles()) {
        // Four a column, and the few just outside that its edge points join up to
        expect(tile.data.datasets[0].data.length).toBeLessThanOrEqual(4 * (tile.width + 6));
      }
    });

    it('hides, without giving up, while the y limits leave no range to draw on', async () => {
      const { c } = await renderOverlay();

      fixture.componentRef.setInput('graphConfig', { ...BASE_CONFIG, yMin: 5, yMax: 5 });
      await settle();
      expect(tiles()).toEqual([]);

      fixture.componentRef.setInput('graphConfig', { ...BASE_CONFIG, yMin: 5, yMax: 50 });
      await settle();
      expectInLine(c);
      expect((fixture.nativeElement as HTMLElement).querySelector('[role="alert"]')).toBeNull();
    });

    it('is painted into the PNG, under the live lines', async () => {
      const { c } = await renderOverlay();
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
      const painted: unknown[] = [];
      const context = Object.getPrototypeOf(document.createElement('canvas').getContext('2d')!) as CanvasRenderingContext2D;
      const paint = vi.spyOn(context, 'drawImage').mockImplementation((image: unknown) => void painted.push(image));

      fixture.componentInstance.savePng();
      paint.mockRestore();

      expect(painted).toEqual([...tiles().map(({ canvas }) => canvas), c.canvas]);
    });

    it('is destroyed with the graph', async () => {
      await renderOverlay();
      const canvases = tiles().map(({ canvas }) => canvas);

      fixture.destroy();

      expect(canvases.length).toBeGreaterThan(0);
      expect(canvases.map((canvas) => Chart.getChart(canvas))).toEqual(canvases.map(() => undefined));
    });

    describe('under a scrolling live window', () => {
      /** A saved line of 10 Hz samples over 10 minutes, whose size `amplitude` sets over time. */
      const wave = (amplitude: (t: number) => number = () => 10) =>
        saved(
          'V 0',
          Array.from({ length: 6_000 }, (_, i): [number, number] => [i * 100, amplitude(i * 100) * Math.sin(i / 7)])
        );
      const RANGE_MS = BASE_CONFIG.timeRangeMs;

      async function renderScrolling(savedGraph = [wave()], inputs: Partial<Record<string, unknown>> = {}) {
        const drawn = vi.fn();
        const voltage = topic('V', [{ x: RANGE_MS, y: 0 }]);
        const c = await render({ valuesSubject: [voltage], realTime: true, savedGraph, ...inputs });
        fixture.componentInstance.savedChartDrawn.subscribe(drawn);
        /** Plots a live point `ms` after the last, which the window scrolls to end at. */
        let now = RANGE_MS;
        const scroll = async (ms: number, y = 0) => {
          now += ms;
          voltage.updates.next([[{ x: now, y }]]);
          await settle();
        };
        return { c, voltage, drawn, scroll };
      }

      it('slides the tiles with the window, redrawing none of them', async () => {
        const { c, drawn, scroll } = await renderScrolling();
        const before = tiles();

        await scroll(150);

        expectWindow(c, 150, RANGE_MS + 150);
        expect(drawn).not.toHaveBeenCalled();
        const after = tiles();
        expect(after.map(({ canvas }) => canvas)).toEqual(before.map(({ canvas }) => canvas));
        const moved = (150 / RANGE_MS) * (c.chartArea.right - c.chartArea.left);
        expect(Math.abs(before[0].x - after[0].x - moved)).toBeLessThanOrEqual(1);
        expectInLine(c);
      });

      it('stays in line through a long scroll, drawing each tile once and never making a live frame wait for it', async () => {
        const { c, drawn, scroll } = await renderScrolling();
        const width = c.chartArea.right - c.chartArea.left;
        runIdle();
        drawn.mockClear();
        let drawnInFrames = 0;
        const frames = 70;
        for (let i = 0; i < frames; i++) {
          const before = drawn.mock.calls.length;
          await scroll(490);
          drawnInFrames += drawn.mock.calls.length - before;
          expectInLine(c);
          runIdle();
        }

        expect(drawnInFrames).toBe(0);
        const scrolledPx = ((frames * 490) / RANGE_MS) * width;
        expect(Math.abs(drawn.mock.calls.length - scrolledPx / tiles()[0].chart.width)).toBeLessThanOrEqual(1);
        // Tiles left behind are reused, not piled up
        expect(savedLayer()!.querySelectorAll('canvas').length).toBeLessThanOrEqual(12);
      });

      it('draws the tile coming into view on the spot when the browser was never idle', async () => {
        const { c, scroll } = await renderScrolling();

        for (let i = 0; i < 20; i++) {
          await scroll(900);
          expectInLine(c);
        }
      });

      it('covers a jump of the window, as after a pause or in a tab left in the background', async () => {
        const { c, scroll } = await renderScrolling();

        await scroll(60_000);

        expectInLine(c);
      });

      it('stretches to a changed y range at once, then swaps in a sharp picture drawn while idle', async () => {
        const { c, drawn, scroll } = await renderScrolling();
        const { max } = c.scales['y'];

        await scroll(150, 19);

        expect(c.scales['y'].max).toBeGreaterThan(max);
        expect(drawn).not.toHaveBeenCalled();
        expect(tiles()[0].scaleY).toBeLessThan(1);
        expectInLine(c);

        // Part way through the redraw the stretched picture still shows, still in line as the window scrolls on
        runIdle(3);
        await scroll(150);
        expect(tiles()[0].scaleY).toBeLessThan(1);
        expectInLine(c);

        runIdle();
        expect(tiles().every(({ scaleX, scaleY }) => scaleX === 1 && scaleY === 1)).toBe(true);
        expectInLine(c);
      });

      /** The saved samples in view that lie past the y range of the tile showing them, so are drawn cut off. */
      const cutOffSamples = (c: Chart) =>
        tiles().flatMap(({ chart: tile }) => {
          const { x, y } = tile.scales;
          const [min, max] = [Math.max(x.min, c.scales['x'].min), Math.min(x.max, c.scales['x'].max)];
          const samples = tile.data.datasets[0].data as unknown as GraphData[];
          return samples.filter((at) => at.x >= min && at.x <= max && (at.y > y.max || at.y < y.min));
        });

      it('widens the y-axis for a saved peak before it scrolls into view, so its tile is drawn ahead whole', async () => {
        const graph = wave((t) => (t > 20_000 ? 18 : 10));
        const { c, drawn, scroll } = await renderScrolling([graph]);
        const { max } = c.scales['y'];
        const peakAt = graph.times[graph.values.findIndex((value) => value > max)];
        runIdle();
        drawn.mockClear();
        let widenedAt: number | undefined;
        let drawnInFrames = 0;
        for (let i = 0; i < 50; i++) {
          const before = drawn.mock.calls.length;
          await scroll(400);
          drawnInFrames += drawn.mock.calls.length - before;
          if (c.scales['y'].max > max) widenedAt ??= c.scales['x'].max;
          expect(cutOffSamples(c)).toEqual([]);
          expectInLine(c);
          runIdle();
        }

        expect(widenedAt).toBeLessThan(peakAt);
        expect(widenedAt).toBeGreaterThan(peakAt - RANGE_MS / 4);
        expect(drawnInFrames).toBe(0);
      });

      it('redraws at once when a pan brings in a peak the picture was drawn too short for', async () => {
        const PEAK_MS = 5_900;
        const { c } = await renderScrolling([wave((t) => (t >= PEAK_MS ? 18 : 10))]);
        fixture.componentInstance.zoomBy(1.45, 0);
        // The axis fits what is in view, no longer what would scroll in next
        expect(c.scales['y'].max).toBeLessThan(18);
        runIdle();
        fixture.componentInstance.panBy(300);
        expectWindow(c, 300, 5_800);
        const { max } = c.scales['y'];
        // The last tile runs on past the peak, drawn for a y range that leaves it out
        expect(tiles().at(-1)!.chart.scales['x'].max).toBeGreaterThan(PEAK_MS + 200);

        fixture.componentInstance.panBy(300);

        expect(c.scales['y'].max).toBeGreaterThan(max);
        expect(cutOffSamples(c)).toEqual([]);
        expectInLine(c);
      });

      it('never changes the saved graph, and draws only its own samples', async () => {
        const graph = wave((t) => 10 + t / 5_000);
        const before = { times: graph.times.slice(), values: graph.values.slice() };
        const samples = new Map(Array.from(graph.times, (t, i) => [t, graph.values[i]]));
        const { c, scroll } = await renderScrolling([graph]);
        const strangers: GraphData[] = [];
        const check = () => {
          for (const { chart: tile } of tiles()) {
            const points = tile.data.datasets[0].data as unknown as GraphData[];
            strangers.push(...points.filter(({ x, y }) => samples.get(x) !== y));
          }
        };

        for (let i = 0; i < 60; i++) {
          await scroll(333, i % 9);
          check();
          runIdle(2);
        }
        fixture.componentInstance.zoomBy(1.4);
        check();
        fixture.componentInstance.panBy(-2_000);
        check();
        c.resize(420, 200);
        check();

        expect(strangers).toEqual([]);
        expect(graph.times).toEqual(before.times);
        expect(graph.values).toEqual(before.values);
      });

      it('holds still while zoomed, then catches up with the live window on reset', async () => {
        const { c, scroll } = await renderScrolling();

        fixture.componentInstance.zoomBy(1.5);
        const held = tiles().map(({ x }) => x);
        await scroll(3_000);
        expect(tiles().map(({ x }) => x)).toEqual(held);

        fixture.componentInstance.resetZoom();
        await settle();
        expectWindow(c, 3_000, RANGE_MS + 3_000);
        expectInLine(c);
      });

      it('leaves off where the saved graph ends, as the live one runs on', async () => {
        const short = saved('V 0', [
          [0, 1],
          [RANGE_MS, 2]
        ]);
        const { scroll } = await renderScrolling([short]);

        await scroll(RANGE_MS / 2);
        expect(tiles().length).toBeGreaterThan(0);
        await scroll(RANGE_MS);

        expect(tiles()).toEqual([]);
      });

      describe('drawn from the live point it was opened at', () => {
        const PAST = -5_000_000;
        /** A Run saved long before the live one, so that at its own times it would never be in view. */
        const pastRun = () => {
          const { key, times, values } = wave();
          return [{ key, times: times.map((t) => t + PAST), values }];
        };

        it('starts at the right edge and scrolls in with the live data, its own times unchanged', async () => {
          const { c, scroll } = await renderScrolling(pastRun(), { savedGraphFromLive: true });

          const { right } = c.chartArea;
          expect(drawnAt(PAST, 0)!.x).toBeCloseTo(right, 0);

          await scroll(RANGE_MS / 2);

          expect(Math.abs(drawnAt(PAST, 0)!.x - c.scales['x'].getPixelForValue(RANGE_MS))).toBeLessThanOrEqual(0.5);

          await scroll(RANGE_MS / 2 + 1_000);
          expectInLine(c, { offsetMs: RANGE_MS - PAST });
          expect(fixture.componentInstance.savedGraph()[0].times[0]).toBe(PAST);
        });

        it('waits for live data, with no axes to read it against until then', async () => {
          const c = await render({
            valuesSubject: [topic('V', [])],
            realTime: true,
            savedGraph: pastRun(),
            savedGraphFromLive: true
          });

          expect(c.scales['x'].options.display).toBe(false);
          expect(tiles()).toEqual([]);
          expect(fixture.nativeElement.textContent).toContain('Waiting for data');
        });

        it('keeps its place when the live graph is cleared, as on a new X range', async () => {
          const { c, scroll } = await renderScrolling(pastRun(), { savedGraphFromLive: true });
          await scroll(4_000);

          fixture.componentRef.setInput('clearGraph', 1);
          await settle();
          await scroll(8_000);

          expectInLine(c, { offsetMs: RANGE_MS - PAST });
        });
      });

      it('hands its own series over as a saved graph, every point as plotted', async () => {
        const points = [
          { x: 1, y: 0.1 },
          { x: 2, y: -3 }
        ];
        await render({ valuesSubject: [topic('V', points), topic('I', [])] });

        expect(fixture.componentInstance.toSavedGraph()).toEqual([
          { key: 'V 0', times: Float64Array.from([1, 2]), values: Float64Array.from([0.1, -3]) }
        ]);
      });
    });

    describe('alignment guard', () => {
      const BANNER = "Saved graph couldn't line up with live data — please reload.";
      const banner = () => (fixture.nativeElement as HTMLElement).querySelector('[role="alert"]');
      const isSaved = (chart: Chart) => chart.canvas.closest('[data-layer="saved"]') !== null;
      const quietErrors = () => vi.spyOn(console, 'error').mockImplementation(() => undefined);

      /** How to put saved tiles out of line, as a Chart.js bug might: all of them, or only until the first rebuild. */
      let fault: { kind: 'plotArea' | 'xMin'; onlyFirst: boolean } | undefined;
      /** Whether the tiles have been hidden, as they are before a rebuild. */
      let hidden: boolean;
      let errors: ReturnType<typeof quietErrors>;

      const isBroken = (chart: Chart, kind: string) =>
        fault?.kind === kind && isSaved(chart) && (!fault.onlyFirst || !hidden);
      const faults: Plugin = {
        id: 'alignmentFaults',
        beforeUpdate(chart) {
          hidden ||= isSaved(chart) && savedLayer()!.style.visibility === 'hidden';
        },
        // A wrong scale min: the saved tile maps every x value 5 s off
        afterDataLimits(chart, { scale }) {
          if (isBroken(chart, 'xMin') && scale.id === 'x') scale.min -= 5_000;
        },
        // Wrong padding: the saved plot area starts 3 px too far right
        afterLayout(chart) {
          if (isBroken(chart, 'plotArea')) chart.chartArea.left += 3;
        }
      };

      beforeEach(() => {
        fault = undefined;
        hidden = false;
        errors = quietErrors();
        Chart.register(faults);
      });

      afterEach(() => {
        Chart.unregister(faults);
        errors.mockRestore();
      });

      it('keeps saved tiles in line visible, without a rebuild, an error or the banner', async () => {
        const { c } = await renderOverlay();

        fixture.componentInstance.zoomBy(1.5);
        c.resize(500, 250);
        await settle();
        runIdle();

        expect(tiles().length).toBeGreaterThan(0);
        expect(hidden).toBe(false);
        expect(errors).not.toHaveBeenCalled();
        expect(banner()).toBeNull();
      });

      it('hides tiles with wrong padding at once, logs why, and shows their rebuild that lines up', async () => {
        fault = { kind: 'plotArea', onlyFirst: true };
        const { c } = await renderOverlay();
        await settle();

        expect(hidden).toBe(true);
        expect(errors).toHaveBeenCalledTimes(1);
        expect(errors.mock.calls[0][1]).toContainEqual(expect.objectContaining({ measure: 'tile.chartArea.left' }));
        expectInLine(c);
        expect(banner()).toBeNull();
      });

      it('hides tiles with a wrong x min for good, with the banner, when their rebuild fails too', async () => {
        fault = { kind: 'xMin', onlyFirst: false };
        await renderOverlay();
        await settle();

        expect(errors).toHaveBeenCalledTimes(2);
        expect(errors.mock.calls[0][1]).toContainEqual(expect.objectContaining({ measure: 'x.getPixelForValue(min)' }));
        expect(savedLayer()!.childElementCount).toBe(0);
        expect(banner()?.textContent?.trim()).toBe(BANNER);
      });

      it('checks a tile drawn ahead too', async () => {
        const voltage = topic('V', [{ x: 10_000, y: 1 }]);
        await render({ valuesSubject: [voltage], realTime: true, savedGraph: SAVED });
        expect(errors).not.toHaveBeenCalled();

        fault = { kind: 'xMin', onlyFirst: false };
        runIdle();
        await settle();

        expect(savedLayer()!.childElementCount).toBe(0);
        expect(banner()?.textContent?.trim()).toBe(BANNER);
      });

      it('does not retry after giving up, however the view changes', async () => {
        fault = { kind: 'xMin', onlyFirst: false };
        const { c } = await renderOverlay();

        fixture.componentInstance.zoomBy(1.5);
        fixture.componentInstance.panBy(10_000);
        c.resize(500, 250);
        await settle();
        runIdle();

        expect(errors).toHaveBeenCalledTimes(2);
        expect(savedLayer()!.childElementCount).toBe(0);
        expect(banner()?.textContent?.trim()).toBe(BANNER);
      });

      it('finds tiles offset on the page when they are first drawn', async () => {
        layoutShift = 3;
        await renderOverlay();
        await settle();

        expect(errors).toHaveBeenCalledTimes(2);
        const left = expect.objectContaining({ measure: 'canvas.left' });
        expect(errors.mock.calls[0][1]).toContainEqual(left);
        expect(tiles()).toEqual([]);
        expect(banner()?.textContent?.trim()).toBe(BANNER);
      });

      it('reads the canvas boxes only when first drawn or resized, not on live frames, zoom or pan', async () => {
        const { c, voltage } = await renderOverlay();
        const afterCreation = boxReads;

        voltage.updates.next([[{ x: 2_000, y: 3 }]]);
        await settle();
        fixture.componentInstance.zoomBy(1.5);
        fixture.componentInstance.panBy(10_000);

        expect(afterCreation).toBeGreaterThan(0);
        expect(boxReads).toBe(afterCreation);

        c.resize(500, 250);

        expect(boxReads).toBeGreaterThan(afterCreation);
      });
    });
  });
});
