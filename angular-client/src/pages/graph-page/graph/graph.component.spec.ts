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
    const savedCanvas = () =>
      (fixture.nativeElement as HTMLElement).querySelector<HTMLCanvasElement>('canvas[data-layer="saved"]');
    const savedChart = () => Chart.getChart(savedCanvas()!) as unknown as Chart<'line'>;
    const expectWindow = (c: Chart, min: number, max: number) => {
      expect(c.scales['x'].min).toBeCloseTo(min, 3);
      expect(c.scales['x'].max).toBeCloseTo(max, 3);
    };
    /** The saved chart has the live chart's plot area and x and y ranges, so a value lands on the same pixel in both. */
    const expectInLine = (live: Chart, axisId = 'y') => {
      const s = savedChart();
      for (const side of ['left', 'top', 'right', 'bottom'] as const) {
        expect(s.chartArea[side]).toBeCloseTo(live.chartArea[side], 9);
      }
      for (const id of ['x', axisId]) {
        expect(s.scales[id].min).toBe(live.scales[id].min);
        expect(s.scales[id].max).toBe(live.scales[id].max);
      }
      const { min, max } = live.scales['x'];
      for (const t of [min, (min + max) / 2, max]) {
        expect(s.scales['x'].getPixelForValue(t)).toBeCloseTo(live.scales['x'].getPixelForValue(t), 6);
      }
      for (const v of [live.scales[axisId].min, 0, live.scales[axisId].max]) {
        expect(s.scales[axisId].getPixelForValue(v)).toBeCloseTo(live.scales[axisId].getPixelForValue(v), 6);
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

      expect(savedCanvas()).toBeNull();
    });

    it('draws with a second chart on its own canvas, sized like the live one and under it', async () => {
      const { c } = await renderOverlay();
      const canvas = savedCanvas()!;

      expect(savedChart()).toBeDefined();
      expect(savedChart()).not.toBe(c);
      expect([canvas.width, canvas.height]).toEqual([c.canvas.width, c.canvas.height]);
      expect([canvas.style.width, canvas.style.height]).toEqual([c.canvas.style.width, c.canvas.style.height]);
      // Earlier in the box, so the live canvas, positioned too, paints over it
      expect(canvas.compareDocumentPosition(c.canvas) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('shows no axes, legend or tooltip of its own, and leaves every gesture to the live chart', async () => {
      await renderOverlay();
      const s = savedChart();

      expect(Object.values(s.scales).every((scale) => scale.options.display === false)).toBe(true);
      expect(s.legend).toBeUndefined();
      expect(s.tooltip).toBeUndefined();
      expect(s.options.events).toEqual([]);
    });

    it('draws each saved series in its live series color, fainter and thinner', async () => {
      const { c } = await renderOverlay();
      const [line] = savedChart().data.datasets;

      expect(line.borderColor).toBe(`${c.data.datasets[0].borderColor as string}99`);
      expect(line.borderWidth ?? savedChart().options.elements?.line?.borderWidth).toBe(1);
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

    it("lines up with the live chart's plot area and scales, so its points land on the live chart's pixels", async () => {
      const { c } = await renderOverlay();

      expectInLine(c);
      const expected = SAVED_POINTS.map(([t, v]) => [
        expect.closeTo(c.scales['x'].getPixelForValue(t), 6),
        expect.closeTo(c.scales['y'].getPixelForValue(v), 6)
      ]);
      const points = savedChart().getDatasetMeta(0).data;
      expect(points.map(({ x, y }) => [x, y])).toEqual(expected);
    });

    it('is not redrawn on a live frame that leaves the scales alone', async () => {
      const { voltage, drawn } = await renderOverlay();

      voltage.updates.next([[{ x: 2_000, y: 3 }]]);
      await settle();
      voltage.updates.next([[{ x: 3_000, y: -4 }]]);
      await settle();

      expect(drawn).not.toHaveBeenCalled();
    });

    it('is redrawn, in line with the live chart, on zoom, pan and resize', async () => {
      const { c, drawn } = await renderOverlay();

      fixture.componentInstance.zoomBy(1.5);
      expect(drawn).toHaveBeenCalledTimes(1);
      expectWindow(c, 25_000, 75_000);
      expectInLine(c);

      fixture.componentInstance.panBy(10_000);
      expect(drawn).toHaveBeenCalledTimes(2);
      expectWindow(c, 35_000, 85_000);
      expectInLine(c);

      c.resize(500, 250);
      expect(drawn).toHaveBeenCalledTimes(3);
      expect([savedCanvas()!.width, savedCanvas()!.height]).toEqual([c.canvas.width, c.canvas.height]);
      expectInLine(c);
    });

    it('follows the live plot area when a live point beyond the saved lines widens the y-axis labels', async () => {
      // The canvas mock measures all text as 0 px wide; give labels a width, so the plot area depends on them
      // (on the mock's own context class, which jsdom's global CanvasRenderingContext2D may not be)
      const context = document.createElement('canvas').getContext('2d')!;
      const measure = vi.spyOn(Object.getPrototypeOf(context) as CanvasRenderingContext2D, 'measureText');
      measure.mockImplementation((text: string) => ({ width: 7 * text.length }) as TextMetrics);
      try {
        const { c, voltage, drawn } = await renderOverlay();
        const { left } = c.chartArea;

        voltage.updates.next([[{ x: 2_000, y: -12_345_678 }]]);
        await settle();

        expect(c.chartArea.left).toBeGreaterThan(left);
        expect(drawn).toHaveBeenCalledTimes(1);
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

      expect(savedChart().data.datasets.map(({ yAxisID }) => yAxisID)).toEqual(['y', 'y1']);
      expectInLine(c, 'y');
      expectInLine(c, 'y1');
    });

    it('hands the saved chart a few points per pixel column, not every sample', async () => {
      const n = 50_000;
      const points = Array.from({ length: n }, (_, i): [number, number] => [(i * X_WINDOW.max) / n, Math.sin(i)]);
      const { c } = await renderOverlay(undefined, [saved('V 0', points)]);
      const width = c.chartArea.right - c.chartArea.left;

      expect(savedChart().data.datasets[0].data.length).toBeLessThanOrEqual(4 * (Math.ceil(width) + 1));
    });

    it('is destroyed with the graph', async () => {
      await renderOverlay();
      const canvas = savedCanvas()!;

      fixture.destroy();

      expect(Chart.getChart(canvas)).toBeUndefined();
    });

    describe('shifted along the time axis', () => {
      const pixelsOf = (points: { x: number; y: number }[]) => points.map(({ x, y }) => [x, y]);
      /** A saved graph's samples as plain numbers, to compare before and after. */
      const samplesOf = (graph: SavedSeries[]) => graph.map(({ times, values }) => [Array.from(times), Array.from(values)]);
      const shiftBy = async (ms: number) => {
        fixture.componentInstance.savedShiftMs.set(ms);
        await settle();
      };

      it('draws every saved line that much later, in one redraw, with the live lines and x window left alone', async () => {
        const graph = [
          SAVED[0],
          saved('I 0', [
            [0, 5],
            [100_000, 15]
          ])
        ];
        const { c, drawn } = await renderOverlay(undefined, graph);
        const live = pixelsOf(c.getDatasetMeta(0).data);

        await shiftBy(20_000);

        expect(drawn).toHaveBeenCalledTimes(1);
        expectWindow(c, X_WINDOW.min, X_WINDOW.max);
        expect(pixelsOf(c.getDatasetMeta(0).data)).toEqual(live);
        graph.forEach(({ times, values }, i) => {
          const points = savedChart().getDatasetMeta(i).data;
          points.forEach(({ x, y }, k) => {
            expect(x).toBeCloseTo(c.scales['x'].getPixelForValue(times[k] + 20_000), 6);
            expect(y).toBeCloseTo(c.scales['y'].getPixelForValue(values[k]), 6);
          });
        });
      });

      it('never changes a saved point: not the stored graph, nor the times and values handed to the saved chart', async () => {
        const before = samplesOf(SAVED);
        const { c } = await renderOverlay();
        const drawnPoints = () =>
          savedChart().data.datasets.map(({ data }) => (data as GraphData[]).map((point) => ({ ...point })));
        const unshifted = drawnPoints();

        await shiftBy(-12_345);

        expect(fixture.componentInstance.savedGraph()).toBe(SAVED);
        expect(samplesOf(SAVED)).toEqual(before);
        expect(drawnPoints()).toEqual(unshifted);
        c.resize(500, 250);
        fixture.componentInstance.panBy(10_000);
        expect(samplesOf(SAVED)).toEqual(before);
      });

      it('goes back to exactly where it was', async () => {
        const { drawn } = await renderOverlay();
        const place = () => pixelsOf(savedChart().getDatasetMeta(0).data);
        const before = place();

        await shiftBy(20_000);
        expect(place()).not.toEqual(before);
        await shiftBy(0);

        expect(place()).toEqual(before);
        expect(drawn).toHaveBeenCalledTimes(2);
      });

      it('stays shifted through zoom, pan and live points, without tripping the alignment guard', async () => {
        const errors = vi.spyOn(console, 'error');
        const { c, voltage } = await renderOverlay();
        await shiftBy(20_000);

        fixture.componentInstance.zoomBy(1.5);
        fixture.componentInstance.panBy(10_000);
        voltage.updates.next([[{ x: 2_000, y: 3 }]]);
        await settle();

        const s = savedChart();
        expect(s.scales['x'].getPixelForValue(50_000)).toBeCloseTo(c.scales['x'].getPixelForValue(70_000), 6);
        expect(errors).not.toHaveBeenCalled();
        expect(savedCanvas()!.style.visibility).toBe('');
      });

      it('fits the y-axis to the saved lines where they are drawn', async () => {
        const { c } = await renderOverlay();
        // 60..100 s of the window now shows the saved graph's first 40 s, which stay above -30
        await shiftBy(60_000);

        expect(c.scales['y'].min).toBeGreaterThan(-50);
        expect(c.scales['y'].max).toBeGreaterThanOrEqual(50);
      });

      it('starts over at 0 with another saved graph', async () => {
        await renderOverlay();
        await shiftBy(20_000);

        fixture.componentRef.setInput('savedGraph', [saved('V 0', [[0, 1]])]);
        await settle();

        expect(fixture.componentInstance.savedShiftMs()).toBe(0);
      });
    });

    describe('matching a point on each graph', () => {
      /** A line at 0 that steps to 50 at `at`, sampled ten times a second until `end` (ms). */
      const step = (at: number, end: number): [number, number][] =>
        Array.from({ length: end / 100 + 1 }, (_, i) => [i * 100, i * 100 < at ? 0 : 50]);
      const asData = (points: [number, number][]): GraphData[] => points.map(([x, y]) => ({ x, y }));
      /** The saved Run steps at 30 s, the live one at 45 s: 15 s apart. */
      const SAVED_RUN = [saved('V 0', step(30_000, 100_000))];
      const liveRun = () => topic('V', asData(step(45_000, 60_000)));

      const host = () => fixture.nativeElement as HTMLElement;
      const button = (label: string) =>
        Array.from(host().querySelectorAll('button')).find(({ textContent }) => textContent?.trim() === label);
      const press = async (label: string) => {
        button(label)!.click();
        await settle();
      };
      const prompt = () => host().querySelector('[role="status"]')?.textContent?.trim();
      const shift = () => fixture.componentInstance.savedShiftMs();

      type ClickOptions = { altKey?: boolean; detail?: number; from?: number };
      /** A real click's events at a time and value, or a drag's when it starts `from` another time. */
      async function click(c: Chart, time: number, value = 25, { from = time, detail = 1, ...keys }: ClickOptions = {}) {
        const clientY = c.scales['y'].getPixelForValue(value);
        const at = (t: number) => ({ clientX: c.scales['x'].getPixelForValue(t), clientY, bubbles: true, detail, ...keys });
        const [start, end] = [at(from), at(time)];
        c.canvas.dispatchEvent(new MouseEvent('pointerdown', start));
        c.canvas.dispatchEvent(new MouseEvent('mousedown', start));
        if (from !== time) document.dispatchEvent(new MouseEvent('mousemove', end));
        c.canvas.dispatchEvent(new MouseEvent('mouseup', end));
        c.canvas.dispatchEvent(new MouseEvent('click', end));
        await settle();
      }

      it('is offered only over a saved graph', async () => {
        await render({ valuesSubject: [liveRun()], realTime: true });
        expect(button('Match Points')).toBeUndefined();

        fixture.componentRef.setInput('savedGraph', SAVED_RUN);
        await settle();
        expect(button('Match Points')).toBeDefined();
        expect(button('Reset Shift')!.disabled).toBe(true);
      });

      it('slides the saved graph so the two clicked moments meet, in one redraw, however roughly each is clicked', async () => {
        const { c, drawn } = await renderOverlay(liveRun(), SAVED_RUN);

        await press('Match Points');
        expect(prompt()).toContain('saved graph');
        await click(c, 30_900); // 5 px past the step
        expect(prompt()).toContain('live graph');
        expect(drawn).not.toHaveBeenCalled();
        await click(c, 45_700);

        expect(shift()).toBe(15_000);
        expect(drawn).toHaveBeenCalledTimes(1);
        expect(prompt()).toBe('Saved graph moved 15.000 s later');
        expect(button('Match Points')).toBeDefined();
      });

      it('puts the saved graph back', async () => {
        const { c, drawn } = await renderOverlay(liveRun(), SAVED_RUN);
        await press('Match Points');
        await click(c, 30_000);
        await click(c, 45_000);

        await press('Reset Shift');

        expect(shift()).toBe(0);
        expect(prompt()).toBe('Saved graph not moved');
        expect(drawn).toHaveBeenCalledTimes(2);
      });

      it('matches again from where the saved graph is now', async () => {
        const { c } = await renderOverlay(liveRun(), SAVED_RUN);
        fixture.componentInstance.savedShiftMs.set(5_000);
        await settle();

        await press('Match Points');
        await click(c, 35_000); // the saved step, drawn 5 s later than its own time
        await click(c, 45_000);

        expect(shift()).toBe(15_000);
      });

      it('takes clicks at different zooms, so each can be as close as it needs', async () => {
        const { c } = await renderOverlay(liveRun(), SAVED_RUN);

        await press('Match Points');
        await click(c, 32_000, 25, { from: 28_000 }); // a drag, so a zoom and not a pick
        expect(prompt()).toContain('saved graph');
        const { min, max } = c.scales['x'];
        expect(max - min).toBeLessThan(4_200);
        await click(c, 30_030);
        fixture.componentInstance.panBy(15_000); // the saved step is out of view now
        await click(c, 45_030);

        expect(shift()).toBe(15_000);
        expectWindow(c, min + 15_000, max + 15_000);
      });

      it('picks exactly under the pointer with Alt held', async () => {
        const { c } = await renderOverlay(liveRun(), SAVED_RUN);

        await press('Match Points');
        await click(c, 31_000, 25, { altKey: true });
        await click(c, 45_500, 25, { altKey: true });

        // To the whole pixel (182 ms) that a mouse points at, off each step rather than on it
        expect(Math.abs(shift() - 14_500)).toBeLessThan(182);
        expect(shift()).not.toBe(15_000);
      });

      it('keeps to the topic clicked on the saved graph when another live line is nearer the pointer', async () => {
        const c = await render({
          valuesSubject: [
            liveRun(),
            topic(
              'I',
              asData(step(46_500, 60_000)).map(({ x, y }) => ({ x, y: y + 30 }))
            )
          ],
          realTime: true,
          xWindow: X_WINDOW,
          savedGraph: SAVED_RUN
        });

        await press('Match Points');
        await click(c, 30_000);
        await click(c, 46_000, 80);

        expect(shift()).toBe(15_000);
      });

      it('asks again when there is nothing to pick under the pointer', async () => {
        const { c } = await renderOverlay(liveRun(), SAVED_RUN);

        await press('Match Points');
        await click(c, 30_000);
        await click(c, 90_000); // the live Run has only got to 60 s

        expect(prompt()).toContain('No live data there');
        expect(shift()).toBe(0);
        await click(c, 45_000);
        expect(shift()).toBe(15_000);
      });

      it('leaves double-click to reset the zoom, taking back the pick its first click made', async () => {
        const { c } = await renderOverlay(liveRun(), SAVED_RUN);
        await press('Match Points');
        await click(c, 32_000, 25, { from: 28_000 });
        const doubleClick = async (time: number) => {
          await click(c, time);
          await click(c, time, 25, { detail: 2 });
          c.canvas.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }));
          await settle();
        };

        await doubleClick(30_000);
        expect(prompt()).toContain('saved graph');
        expectWindow(c, X_WINDOW.min, X_WINDOW.max);

        await click(c, 30_000);
        await doubleClick(45_000);
        expect(prompt()).toContain('live graph');
        expect(shift()).toBe(0);
      });

      it('holds a window that follows the live data still until the match is made', async () => {
        const voltage = liveRun();
        const c = await render({
          valuesSubject: [voltage],
          realTime: true,
          graphConfig: { ...BASE_CONFIG, timeRangeMs: 60_000 },
          savedGraph: SAVED_RUN
        });

        await press('Match Points');
        voltage.updates.next([[{ x: 62_000, y: 50 }]]);
        await settle();
        expectWindow(c, 0, 60_000);
        await click(c, 30_000);
        await click(c, 45_000);

        expect(shift()).toBe(15_000);
        expectWindow(c, 2_000, 62_000);
      });

      it('is cancelled by Escape or its button, leaving the saved graph where it was', async () => {
        const { c, drawn } = await renderOverlay(liveRun(), SAVED_RUN);

        await press('Match Points');
        expect(document.activeElement).toBe(c.canvas);
        await click(c, 30_000);
        c.canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await settle();
        expect(document.activeElement).toBe(button('Match Points'));

        await press('Match Points');
        await press('Cancel Match');
        await click(c, 45_000);

        expect(shift()).toBe(0);
        expect(prompt()).toBe('Saved graph not moved');
        expect(drawn).not.toHaveBeenCalled();
      });

      it('traces the saved line being picked over the live chart, without redrawing the saved chart', async () => {
        const { c, drawn } = await renderOverlay(liveRun(), SAVED_RUN);
        type Draw = { type: string; props: { path: { type: string; props: { x: number; y: number } }[] } };
        const ctx = c.ctx as unknown as { __getDrawCalls(): Draw[]; __clearDrawCalls(): void };
        const points = savedChart().getDatasetMeta(0).data;
        const [, second] = points;
        /** Whether the last frame drew a line through the saved line's points on the live canvas. */
        const traced = () =>
          ctx
            .__getDrawCalls()
            .some(
              ({ type, props: { path } }) =>
                type === 'stroke' && path.some(({ props: p }) => p.x === second.x && p.y === second.y)
            );
        const moveTo = async (value: number) => {
          ctx.__clearDrawCalls();
          const [clientX, clientY] = [c.scales['x'].getPixelForValue(20_000), c.scales['y'].getPixelForValue(value)];
          c.canvas.dispatchEvent(new MouseEvent('mousemove', { clientX, clientY, bubbles: true }));
          await settle();
        };

        await press('Match Points');
        await moveTo(40); // well above the saved line there, at 0
        expect(traced()).toBe(false);
        await moveTo(1);
        expect(traced()).toBe(true);
        await click(c, 30_000);
        await moveTo(40);
        expect(traced()).toBe(true);
        expect(drawn).not.toHaveBeenCalled();
      });

      it('can be done from the keyboard', async () => {
        const { c } = await renderOverlay(liveRun(), SAVED_RUN);
        const { x } = c.scales;
        /** Moves the pointer from the middle of the plot to a time by arrow keys, ten pixels a press with Shift. */
        const pick = async (from: number, to: number) => {
          const px = Math.round(x.getPixelForValue(to) - x.getPixelForValue(from));
          const arrow = px < 0 ? 'ArrowLeft' : 'ArrowRight';
          const keys = [
            ...Array.from({ length: Math.floor(Math.abs(px) / 10) }, () => ({ key: arrow, shiftKey: true })),
            ...Array.from({ length: Math.abs(px) % 10 }, () => ({ key: arrow })),
            { key: 'Enter' }
          ];
          for (const key of keys) {
            c.canvas.dispatchEvent(new KeyboardEvent('keydown', { ...key, bubbles: true, cancelable: true }));
          }
          await settle();
        };

        await press('Match Points');
        await pick(50_000, 30_000);
        await pick(30_000, 45_000);

        expect(shift()).toBe(15_000);
      });

      it('shows no tooltip while matching', async () => {
        const { c } = await renderOverlay(liveRun(), SAVED_RUN);
        const hover = async () => {
          const [clientX, clientY] = [c.scales['x'].getPixelForValue(50_000), 100];
          c.canvas.dispatchEvent(new MouseEvent('mousemove', { clientX, clientY, bubbles: true }));
          await settle();
          return c.tooltip!.getActiveElements().length;
        };
        expect(await hover()).toBe(1);

        await press('Match Points');
        expect(await hover()).toBe(0);
        await press('Cancel Match');
        expect(await hover()).toBe(1);
      });

      it('keeps the first pick when its topic changes axis before the second', async () => {
        const c = await render({
          valuesSubject: [topic('I', [{ x: 1_000, y: 900 }]), liveRun()],
          realTime: true,
          showMultipleYAxes: true,
          xWindow: X_WINDOW,
          savedGraph: SAVED_RUN
        });
        await press('Match Points');
        const { x, y1 } = c.scales;
        const at = { clientX: x.getPixelForValue(30_000), clientY: y1.getPixelForValue(25), bubbles: true, detail: 1 };
        c.canvas.dispatchEvent(new MouseEvent('click', at));
        await settle();
        expect(prompt()).toContain('live graph');

        fixture.componentRef.setInput('showMultipleYAxes', false);
        await settle();
        await click(c, 45_000);

        expect(shift()).toBe(15_000);
      });

      it('starts over with another saved graph', async () => {
        const { c } = await renderOverlay(liveRun(), SAVED_RUN);
        await press('Match Points');
        await click(c, 30_000);

        fixture.componentRef.setInput('savedGraph', SAVED);
        await settle();

        expect(button('Match Points')).toBeDefined();
        expect(prompt()).toBe('Saved graph not moved');
      });
    });

    describe('alignment guard', () => {
      const BANNER = "Saved graph couldn't line up with live data — please reload.";
      const banner = () => (fixture.nativeElement as HTMLElement).querySelector('[role="alert"]');
      const isSaved = (chart: Chart) => chart.canvas.dataset['layer'] === 'saved';
      const quietErrors = () => vi.spyOn(console, 'error').mockImplementation(() => undefined);

      /** How to put saved charts out of line, as a Chart.js bug might: all of them, or only the first one created. */
      let fault: { kind: 'plotArea' | 'xMin'; onlyFirst: boolean } | undefined;
      /** The saved charts created, in order: a second one is a rebuild. */
      let created: Chart[];
      /** The saved canvas's visibility as the rebuilt chart was created. */
      let visibilityAtRebuild: string | undefined;
      let errors: ReturnType<typeof quietErrors>;

      const isBroken = (chart: Chart, kind: string) =>
        fault?.kind === kind && isSaved(chart) && (!fault.onlyFirst || chart === created[0]);
      const faults: Plugin = {
        id: 'alignmentFaults',
        afterInit(chart) {
          if (!isSaved(chart)) return;
          created.push(chart);
          if (created.length === 2) visibilityAtRebuild = chart.canvas.style.visibility;
        },
        // A wrong scale min: the saved chart maps every x value 5 s off
        afterDataLimits(chart, { scale }) {
          if (isBroken(chart, 'xMin') && scale.id === 'x') scale.min -= 5_000;
        },
        // Wrong padding: the saved plot area starts 3 px right of the live one
        afterLayout(chart) {
          if (isBroken(chart, 'plotArea')) chart.chartArea.left += 3;
        }
      };

      /** Lays the canvases out as a browser would, the saved one `offsetPx` to the right; counts reads of their boxes. */
      function placeCanvases(offsetPx = 0) {
        const reads = { count: 0 };
        vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
          const { width, height } = CHART_SIZE;
          if (this instanceof HTMLCanvasElement) {
            reads.count++;
            return new DOMRect(this.dataset['layer'] === 'saved' ? offsetPx : 0, 0, width, height);
          }
          return this.querySelector(':scope > canvas') !== null ? new DOMRect(0, 0, width, height) : new DOMRect();
        });
        return reads;
      }

      beforeEach(() => {
        fault = undefined;
        created = [];
        visibilityAtRebuild = undefined;
        errors = quietErrors();
        Chart.register(faults);
      });

      afterEach(() => {
        Chart.unregister(faults);
        errors.mockRestore();
      });

      it('keeps a saved chart in line visible, without a rebuild, an error or the banner', async () => {
        placeCanvases();
        const { c } = await renderOverlay();

        fixture.componentInstance.zoomBy(1.5);
        c.resize(500, 250);
        await settle();

        expect(savedCanvas()!.style.visibility).toBe('');
        expect(created.length).toBe(1);
        expect(errors).not.toHaveBeenCalled();
        expect(banner()).toBeNull();
      });

      it('hides a saved chart with wrong padding at once, logs why, and shows its rebuild that lines up', async () => {
        fault = { kind: 'plotArea', onlyFirst: true };
        await renderOverlay();
        await settle();

        expect(visibilityAtRebuild).toBe('hidden');
        expect(created.length).toBe(2);
        expect(Chart.getChart(savedCanvas()!)).toBe(created[1]);
        expect(errors).toHaveBeenCalledTimes(1);
        expect(errors.mock.calls[0][1]).toContainEqual(expect.objectContaining({ measure: 'chartArea.left' }));
        expect(savedCanvas()!.style.visibility).toBe('');
        expect(banner()).toBeNull();
      });

      it('hides a saved chart with a wrong x min for good, with the banner, when its rebuild fails too', async () => {
        fault = { kind: 'xMin', onlyFirst: false };
        await renderOverlay();
        await settle();

        expect(created.length).toBe(2);
        expect(errors).toHaveBeenCalledTimes(2);
        expect(errors.mock.calls[0][1]).toContainEqual(expect.objectContaining({ measure: 'x.getPixelForValue(min)' }));
        expect(savedCanvas()!.style.visibility).toBe('hidden');
        expect(Chart.getChart(savedCanvas()!)).toBeUndefined();
        expect(banner()?.textContent?.trim()).toBe(BANNER);
      });

      it('does not retry after giving up, however the view changes', async () => {
        fault = { kind: 'xMin', onlyFirst: false };
        const { c } = await renderOverlay();

        fixture.componentInstance.zoomBy(1.5);
        fixture.componentInstance.panBy(10_000);
        c.resize(500, 250);
        await settle();

        expect(created.length).toBe(2);
        expect(errors).toHaveBeenCalledTimes(2);
        expect(savedCanvas()!.style.visibility).toBe('hidden');
        expect(banner()?.textContent?.trim()).toBe(BANNER);
      });

      it('finds a saved canvas offset on the page when the saved chart is created', async () => {
        placeCanvases(3);
        await renderOverlay();
        await settle();

        expect(created.length).toBe(2);
        expect(errors).toHaveBeenCalledTimes(2);
        expect(errors.mock.calls[0][1]).toContainEqual({ measure: 'canvas.left', live: 0, saved: 3 });
        expect(savedCanvas()!.style.visibility).toBe('hidden');
        expect(banner()?.textContent?.trim()).toBe(BANNER);
      });

      it('reads the canvas boxes only on creation and resize, not on live frames, zoom or pan', async () => {
        const reads = placeCanvases();
        const { c, voltage } = await renderOverlay();
        const afterCreation = reads.count;

        voltage.updates.next([[{ x: 2_000, y: 3 }]]);
        await settle();
        fixture.componentInstance.zoomBy(1.5);
        fixture.componentInstance.panBy(10_000);

        expect(afterCreation).toBeGreaterThan(0);
        expect(reads.count).toBe(afterCreation);

        c.resize(500, 250);

        expect(reads.count).toBeGreaterThan(afterCreation);
      });
    });
  });
});
