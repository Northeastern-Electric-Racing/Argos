import {
  ChangeDetectorRef,
  Component,
  computed,
  effect,
  input,
  OnDestroy,
  ChangeDetectionStrategy,
  untracked,
  inject,
  DestroyRef,
  ElementRef,
  viewChild,
  signal,
  afterNextRender,
  output
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subject, takeUntil } from 'rxjs';
import {
  Chart,
  Decimation,
  Interaction,
  Legend,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  Tooltip
} from 'chart.js';
import zoomPlugin from 'chartjs-plugin-zoom';
import { BaseChartDirective, provideCharts } from 'ng2-charts';
import { ButtonComponent } from 'src/components/argos-button/argos-button.component';
import { binarySearchInsertIndex } from 'src/utils/array.utils';
import { GraphData, GraphInfo, ObservableGraphInfo } from 'src/utils/types.utils';
import {
  buildBaseOptions,
  buildCsv,
  buildYScales,
  Cursor,
  cursorOf,
  cursorPlugin,
  cursorPositioner,
  MIN_X_RANGE_MS,
  nearestPerSeries,
  SERIES_COLORS,
  SeriesDataset,
  yAxisIdFor
} from './graph-chart.utils';
import { describeGap, GapReadoutComponent } from './gap-readout/gap-readout.component';
import { createSavedChart, SavedChartDraw, SavedSeries } from './saved-chart.utils';
import { createSavedGap, GapReading } from './saved-gap.utils';

// The uPlot-style hover: every series at the cursor's time, in a tooltip beside the cursor (see chartOptions)
Interaction.modes.nearestPerSeries = nearestPerSeries;
Tooltip.positioners.cursor = cursorPositioner;

/** Which way each key moves the crosshair; Escape only hides it (see moveCursor). */
const CURSOR_KEYS: Partial<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  Escape: [0, 0]
};

/** Saves a URL's content as argos-graph-<time>.<extension>. */
function download(href: string, extension: string): void {
  const link = document.createElement('a');
  link.href = href;
  // Joined rather than a template literal: tw-lint reads "graph-${" as a built h-* class
  const time = new Date().toISOString().replace(/[:.]/g, '-');
  link.download = 'argos-graph-' + time + '.' + extension;
  link.click();
}

@Component({
  selector: 'graph',
  templateUrl: './graph.component.html',
  // A flex item that may get smaller than the canvas's current size, so Chart.js gets a smaller box to fit
  host: { class: 'block min-h-0 min-w-0' },
  imports: [BaseChartDirective, ButtonComponent, GapReadoutComponent],
  // Register only what the line chart uses, so the rest of Chart.js tree-shakes out
  providers: [
    provideCharts({
      registerables: [LineController, LineElement, PointElement, LinearScale, Tooltip, Legend, Decimation, zoomPlugin]
    })
  ],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export default class CustomGraphComponent implements OnDestroy {
  private destroyRef = inject(DestroyRef);
  /** Emits when the topics change, ending the subscriptions made for the previous ones. */
  private valuesChange$ = new Subject<void>();
  private chartDirective = viewChild<BaseChartDirective<'line', GraphData[]>>(BaseChartDirective);
  showMultipleYAxes = input<boolean>(false);
  valuesSubject = input.required<ObservableGraphInfo[]>();
  isPaused = input<boolean>(false);
  realTime = input<boolean>(false);
  clearGraph = input<number>(0);
  graphConfig = input.required<{
    maxPoints: number;
    yMin: number | null;
    yMax: number | null;
    rangeMode: 'time' | 'points';
    timeRangeMs: number;
  }>();
  range = input<number | undefined>(undefined);
  /** A saved graph drawn under the live lines, by a second chart on its own canvas (see createSavedChart). */
  savedGraph = input<readonly SavedSeries[]>([]);
  /** A fixed x window (epoch ms), such as a saved graph's span, instead of the one that follows the data. */
  xWindow = input<{ min: number; max: number } | undefined>(undefined);
  /** Emits how long each redraw of the saved chart took. */
  savedChartDrawn = output<SavedChartDraw>();
  private savedCanvas = viewChild<ElementRef<HTMLCanvasElement>>('savedCanvas');
  /** True once the saved chart couldn't be lined up with the live one, even rebuilt; the template says to reload. */
  readonly savedChartMisaligned = signal(false);
  private savedChart = createSavedChart({
    canvas: () => this.savedCanvas()?.nativeElement,
    series: () => this.savedGraph(),
    onDraw: (draw) => this.savedChartDrawn.emit(draw),
    onMisaligned: () => this.savedChartMisaligned.set(true)
  });

  private changeDetector = inject(ChangeDetectorRef);
  private gapReadout = viewChild(GapReadoutComponent);
  /** The saved graph hovering compares live with: none once its chart is hidden for being out of line. */
  private comparedGraph = computed(() => (this.savedChartMisaligned() ? [] : this.savedGraph()));
  /** Live, saved and the gap at the pointer, for the hover table; null while there is nothing to show. */
  protected readonly gapReading = signal<GapReading | null>(null);
  /** What the crosshair reads, for screen readers. Only as the arrow keys move it: hovering would never stop talking. */
  protected readonly spokenGap = signal('');
  private keyMoved = false;
  /** Where the arrow keys have the crosshair, ahead of the frame that draws it there; null once the pointer moves. */
  private keyCursor: Cursor | null = null;
  /** True from a pointer move until just before Chart.js, which handles moves once a frame, draws it. */
  private movePending = false;
  private gapRenderQueued = false;
  private savedGap = createSavedGap({ series: () => this.comparedGraph(), onRead: (reading) => this.showGaps(reading) });

  /** True once the user zooms or pans; live windowing pauses until they reset. */
  readonly zoomed = signal(false);
  /** False until a series has a point; the template shows an empty-state message instead of bare axes. */
  readonly hasData = signal(false);
  // label -> x,y (topic, data point). These arrays are handed to Chart.js as-is (parsing: false).
  data = new Map<string, GraphData[]>();
  timeRangeMs: number | undefined = undefined;
  private datasets = new Map<string, SeriesDataset>();
  private frame: number | undefined;

  readonly chartData: { datasets: SeriesDataset[] } = { datasets: [] };
  // A zoom or pan on an empty chart moves its placeholder 0..1 axis; ignore it, or data arriving next would stay hidden
  readonly chartOptions = buildBaseOptions({ onZoom: () => this.zoomed.set(this.hasData()) });
  // The saved graph's marks go under the crosshair and live dots
  readonly chartPlugins = [this.savedGap, cursorPlugin, this.savedChart.plugin];

  constructor() {
    // Not in the template, where each move would check the whole view
    inject<ElementRef<HTMLElement>>(ElementRef).nativeElement.addEventListener('pointermove', () => this.pointerMoved());
    afterNextRender(() => this.updateChart());
    effect(() => {
      if (this.isPaused()) {
        untracked(() => this.resetRange());
      }
    });
    effect(() => {
      this.graphConfig();
      untracked(() => this.resetRange());
    });

    effect(() => {
      this.realTime();
      this.clearGraph();
      this.valuesSubject();
      this.data = new Map();
      this.datasets.clear();
      this.timeRangeMs = undefined;
      // A zoom window from the old data would leave the new data off-screen
      untracked(() => this.resetZoom());
    });

    effect(() => {
      this.comparedGraph();
      this.xWindow();
      untracked(() => {
        this.savedChart.invalidate();
        this.updateChart();
      });
    });

    effect(() => {
      // Per-topic axes are rebuilt every frame (see syncChart), so they stay matched to the selected topics (#630)
      this.showMultipleYAxes();
      untracked(() => this.updateChart());
    });
    effect(() => {
      // End the subscriptions made for the previous topics
      this.valuesChange$.next();

      this.valuesSubject().forEach(({ label, updates }) => {
        updates
          .pipe(takeUntil(this.valuesChange$), takeUntilDestroyed(this.destroyRef))
          .subscribe((data) => this.graphInfoCallback({ label, data }));
      });

      untracked(() => this.updateChart());
    });
  }

  ngOnDestroy(): void {
    if (this.frame !== undefined) {
      cancelAnimationFrame(this.frame);
      this.frame = undefined;
    }
  }

  private get chart(): Chart<'line', GraphData[]> | undefined {
    return this.chartDirective()?.chart;
  }

  /**
   * Asks for a redraw on the next animation frame. Bursts of incoming points (many topics,
   * high rates) merge into one Chart.js update per frame instead of one per message.
   */
  updateChart = () => {
    // No pause guard: incoming points are already dropped while paused (graphInfoCallback, and the graph page),
    // so a paused sync only redraws the frozen data, and resets (Clear Graph, pause while zoomed) still apply
    if (this.frame !== undefined) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = undefined;
      this.syncChart();
    });
  };

  /** Pushes the current series, axes and x window into Chart.js and redraws without animation. */
  private syncChart(): void {
    const { chart } = this;
    if (!chart) return;
    const multipleYAxes = this.showMultipleYAxes();
    const config = this.graphConfig();
    const keys = Array.from(this.data.keys());

    // Reuse dataset objects across frames: Chart.js keys its per-dataset state (legend toggles) on identity
    chart.data.datasets = Array.from(this.data, ([key, points], index) => {
      let dataset = this.datasets.get(key);
      if (!dataset) {
        const color = SERIES_COLORS[this.datasets.size % SERIES_COLORS.length];
        dataset = { label: key, data: points, samples: points, borderColor: color, backgroundColor: color };
        this.datasets.set(key, dataset);
      }
      dataset.yAxisID = yAxisIdFor(index, multipleYAxes);
      return dataset;
    });

    const options = chart.config.options!;
    const scales = options.scales!;
    for (const id of Object.keys(scales)) {
      if (id !== 'x') delete scales[id];
    }
    const colors = chart.data.datasets.map((dataset) => dataset.borderColor as string);
    Object.assign(scales, buildYScales(keys, multipleYAxes, config, colors));
    // Over a saved graph, the hover table shows live values too
    options.plugins!.tooltip!.enabled = this.comparedGraph().length === 0;
    const saved = this.savedGraph();
    if (saved.length) {
      for (const id of Object.keys(scales)) {
        if (id !== 'x') Object.assign(scales[id]!, this.savedChart.fitY(id));
      }
    }

    const series = Array.from(this.data.values()).filter((points) => points.length > 0);
    const hasData = series.length > 0 || saved.length > 0;
    this.hasData.set(hasData);
    // Hidden with no data (the empty state says why), but kept when every series is hidden from the legend,
    // which 'auto' would also blank. Per-series axes stay 'auto' so a hidden series takes its axis with it.
    const x = scales['x']!;
    x.display = hasData;
    if (!multipleYAxes) scales['y']!.display = hasData;

    // The x window, set as the scale's min/max rather than left to Chart.js: the y-axes fit, and decimation runs, only
    // within those. Held while zoomed or mid-gesture, where a drag-zoom box maps to the times under it on release.
    if (!this.zoomed() && !chart.isZoomingOrPanning()) {
      const bounds = this.xWindow() ?? this.dataWindow(series);
      x.min = bounds?.min;
      x.max = bounds?.max;
    }

    chart.update('none');
  }

  /** Shows what the chart just read at the pointer in the hover table. */
  private showGaps(reading: GapReading | null): void {
    const last = this.gapReading();
    if (!reading && !last) return;
    this.gapReading.set(reading);
    if (!reading) this.spokenGap.set('');
    // A frame of live data can draw between a key and the move it asks for
    else if (this.keyMoved && (reading.cursor.x !== last?.cursor.x || reading.cursor.y !== last.cursor.y)) {
      this.spokenGap.set(describeGap(reading));
      this.keyMoved = false;
    }
    // Live data and a pointer move can each draw the chart in one frame; only the last one's reading is rendered
    if (this.frame !== undefined || this.movePending || this.gapRenderQueued) return;
    this.gapRenderQueued = true;
    // Rendered in the frame the chart drew in, once its own work is done; left to Angular, the table would trail the
    // crosshair by a frame
    queueMicrotask(() => {
      this.gapRenderQueued = false;
      if (this.destroyRef.destroyed) return;
      this.changeDetector.detectChanges();
      this.gapReadout()?.place();
    });
  }

  /**
   * The x window that follows the data: the live range back from the latest point in real-time mode, all data in
   * historical mode, and never under MIN_X_RANGE_MS (Chart.js would pad a lone point by 5% of its epoch value).
   */
  private dataWindow(series: GraphData[][]): { min: number; max: number } | undefined {
    if (series.length === 0) return undefined;
    // Series are kept sorted by x, so their ends bound the data
    const max = Math.max(...series.map((points) => points.at(-1)!.x));
    const min = Math.min(...series.map((points) => points[0].x));
    const range = Math.max(this.liveRangeMs() ?? max - min, MIN_X_RANGE_MS);
    return { min: max - range, max };
  }

  /** The real-time window's length, or undefined in historical mode, which fits all data. */
  private liveRangeMs(): number | undefined {
    if (!this.realTime()) return undefined;
    const config = this.graphConfig();
    return config.rangeMode === 'time' ? config.timeRangeMs : this.timeRangeMs;
  }

  graphInfoCallback = (info: GraphInfo) => {
    // Skip processing if paused
    if (this.isPaused()) {
      return;
    }
    info.data.forEach((value, i) => {
      const seriesLabel = info.label + ' ' + i;
      if (!this.data.has(seriesLabel)) {
        this.data.set(seriesLabel, []);
      }
      const line = this.data.get(seriesLabel)!;

      value.forEach((val) => {
        const point = { x: val.x, y: Math.round(val.y * 10000) / 10000 };

        // if the point is in order according to it's timestamp, just push it to the end of the line
        if (line.length === 0 || val.x >= line.at(-1)!.x) {
          line.push(point);
        } else {
          // Out of order: binary search for correct sorted position
          // (very rare but it's nice to be able to assume sorted data for efficient trimming later)
          const idx = binarySearchInsertIndex(line, val.x);
          line.splice(idx, 0, point);
        }
      });

      // Trim after processing all points in this series batch
      if (this.realTime() && line.length > 0) {
        const config = this.graphConfig();
        const latestX = line[line.length - 1].x;

        if (config.rangeMode === 'time') {
          // remove point if outside the time range + 10% buffer (for better UX)
          const buffer = config.timeRangeMs * 0.1;
          const cutoff = latestX - config.timeRangeMs - buffer;
          if (line[0].x < cutoff) {
            line.shift();
          }
        } else if (line.length > config.maxPoints * 1.1) {
          const shiftedPoint = line.shift();
          // point based trim requires is to calculate the max time range we can show that
          // doesn't show points being deleted. So we default to smallest range.
          const timeDiff = shiftedPoint !== undefined ? latestX - shiftedPoint.x : 0;
          this.timeRangeMs = timeDiff < (this.timeRangeMs ?? Number.MAX_SAFE_INTEGER) ? timeDiff : this.timeRangeMs;
        }
      }
    });

    this.updateChart();
  };

  /** Drops any user zoom/pan and lets the chart follow the live window (or fit all data) again. */
  resetZoom = (): void => {
    this.chart?.resetZoom('none');
    this.zoomed.set(false);
    this.updateChart();
  };

  // The plugin scales the range by (2 - factor): 0.8x in, then 1.25x out, so Zoom Out undoes Zoom In
  zoomIn = () => this.zoomBy(1.2);
  zoomOut = () => this.zoomBy(0.75);

  /**
   * Zooms the x-axis about its centre, or about the time `at`, as a wheel zoom does about the cursor; like a drag-zoom,
   * this stops the live window from following (onZoom).
   */
  zoomBy(factor: number, at?: number): void {
    const { chart } = this;
    if (!chart) return;
    const focalPoint = at === undefined ? undefined : { x: chart.scales['x'].getPixelForValue(at), y: chart.chartArea.top };
    chart.zoom({ x: factor, focalPoint }, 'none');
  }

  /** Pans the x-axis by `ms` (later for positive) through the zoom plugin, as a shift-drag that far would. */
  panBy(ms: number): void {
    const { chart } = this;
    if (!chart) return;
    const { x } = chart.scales;
    // As a drag's onPanStart does: the live window stops following
    this.zoomed.set(this.hasData());
    // The plugin pans by pixels, the other way to the drag
    chart.pan({ x: (-ms * x.width) / (x.max - x.min) }, undefined, 'none');
  }

  /** The pointer takes the crosshair over from the arrow keys, and will draw the chart later in this frame. */
  private pointerMoved(): void {
    this.keyCursor = null;
    this.movePending = true;
    requestAnimationFrame(() => (this.movePending = false));
  }

  /** Moves the crosshair with the arrow keys, 1 px at a time or 10 with Shift, as the pointer would; Escape hides it. */
  protected moveCursor(event: KeyboardEvent): void {
    const { chart } = this;
    const direction = CURSOR_KEYS[event.key];
    if (!chart || !direction) return;
    event.preventDefault();
    const [dx, dy] = direction;
    const { left, right, top, bottom } = chart.chartArea;
    const from = this.keyCursor ?? cursorOf(chart) ?? { x: (left + right) / 2, y: (top + bottom) / 2 };
    const step = event.shiftKey ? 10 : 1;
    this.keyCursor = {
      x: Math.max(left, Math.min(from.x + dx * step, right)),
      y: Math.max(top, Math.min(from.y + dy * step, bottom))
    };
    this.keyMoved = event.key !== 'Escape';
    const box = chart.canvas.getBoundingClientRect();
    chart.canvas.dispatchEvent(
      new MouseEvent(event.key === 'Escape' ? 'mouseout' : 'mousemove', {
        clientX: box.left + this.keyCursor.x,
        clientY: box.top + this.keyCursor.y
      })
    );
  }

  /** Downloads the series shown (not hidden from the legend) as CSV, at full resolution, not the decimated points drawn. */
  saveCsv = () => {
    const { chart } = this;
    // Datasets follow the data's order; a series added since the last frame has none yet, and isn't hidden
    const shown = new Map(
      Array.from(this.data).filter((_, i) => !chart || i >= chart.data.datasets.length || chart.isDatasetVisible(i))
    );
    const url = URL.createObjectURL(new Blob([buildCsv(shown)], { type: 'text/csv' }));
    download(url, 'csv');
    // Released once the click has handed the file to the browser's download
    setTimeout(() => URL.revokeObjectURL(url));
  };

  /** Downloads the chart as a PNG, on the page's background (the canvas itself is transparent). */
  savePng = () => {
    const { chart } = this;
    if (!chart) return;
    const image = document.createElement('canvas');
    image.width = chart.canvas.width;
    image.height = chart.canvas.height;
    const context = image.getContext('2d')!;
    context.fillStyle = getComputedStyle(document.body).backgroundColor;
    context.fillRect(0, 0, image.width, image.height);
    const savedCanvas = this.savedCanvas()?.nativeElement;
    if (savedCanvas) context.drawImage(savedCanvas, 0, 0);
    context.drawImage(chart.canvas, 0, 0);
    download(image.toDataURL('image/png'), 'png');
  };

  resetRange() {
    this.timeRangeMs = undefined;
    this.resetZoom();
  }
}
