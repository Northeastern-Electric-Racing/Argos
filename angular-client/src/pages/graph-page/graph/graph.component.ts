import {
  Component,
  effect,
  input,
  OnDestroy,
  ChangeDetectionStrategy,
  untracked,
  inject,
  DestroyRef,
  viewChild,
  signal,
  afterNextRender,
  ElementRef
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
import { buildGraphLink, encodeGraphSnapshotToFit } from 'src/utils/graph-link.utils';
import { ToastService } from 'src/ui/toast/toast.service';
import { injectFocusAfterRender } from 'src/ui/focus/focus-after-render';
import { UiInputDirective, UiLabelDirective } from 'src/ui/field/field.directive';
import {
  buildBaseOptions,
  buildCsv,
  buildYScales,
  cursorPlugin,
  cursorPositioner,
  MIN_X_RANGE_MS,
  nearestPerSeries,
  SERIES_COLORS,
  SeriesDataset,
  yAxisIdFor
} from './graph-chart.utils';

/**
 * The longest graph link copied, in characters. Slack truncates a message at 40,000; this leaves room for the rest of
 * the URL and a line of text.
 */
export const MAX_LINK_PAYLOAD = 32_000;

// The uPlot-style hover: every series at the cursor's time, in a tooltip beside the cursor (see chartOptions)
Interaction.modes.nearestPerSeries = nearestPerSeries;
Tooltip.positioners.cursor = cursorPositioner;

/** Saves a URL's content as argos-graph-<time>.<extension>. */
function download(href: string, extension: string): void {
  const link = document.createElement('a');
  link.href = href;
  // Joined rather than a template literal: tw-lint reads "graph-${" as a built h-* class
  const time = new Date().toISOString().replace(/[:.]/g, '-');
  link.download = 'argos-graph-' + time + '.' + extension;
  link.click();
}

/**
 * Puts text on the clipboard, false where the page has none (plain HTTP, as the car's router serves Argos) or the
 * browser refuses. The text goes in as a promise, so the write starts within the click: Safari refuses a write
 * started after an await.
 */
async function writeClipboard(text: Promise<string>): Promise<boolean> {
  try {
    await navigator.clipboard.write([
      new ClipboardItem({ 'text/plain': text.then((t) => new Blob([t], { type: 'text/plain' })) })
    ]);
    return true;
  } catch {
    return false;
  }
}

@Component({
  selector: 'graph',
  templateUrl: './graph.component.html',
  // A flex item that may get smaller than the canvas's current size, so Chart.js gets a smaller box to fit
  host: { class: 'block min-h-0 min-w-0' },
  imports: [BaseChartDirective, ButtonComponent, UiInputDirective, UiLabelDirective],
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
  private toastService = inject(ToastService);
  private focusAfterRender = injectFocusAfterRender();
  private linkField = viewChild<ElementRef<HTMLInputElement>>('linkField');
  private host: ElementRef<HTMLElement> = inject(ElementRef);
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
  /** What a copied link calls the graph, such as the Run it shows. */
  title = input<string>('');

  /** True once the user zooms or pans; live windowing pauses until they reset. */
  readonly zoomed = signal(false);
  /** A link Copy Link couldn't put on the clipboard, shown in a field to copy by hand. */
  readonly linkToCopy = signal<string | undefined>(undefined);
  /** False until a series has a point; the template shows an empty-state message instead of bare axes. */
  readonly hasData = signal(false);
  // label -> x,y (topic, data point). These arrays are handed to Chart.js as-is (parsing: false).
  data = new Map<string, GraphData[]>();
  /** Each series' topic and value index, which its label joins. */
  private lineOf = new Map<string, { topic: string; index: number }>();
  timeRangeMs: number | undefined = undefined;
  private datasets = new Map<string, SeriesDataset>();
  private frame: number | undefined;

  readonly chartData: { datasets: SeriesDataset[] } = { datasets: [] };
  // A zoom or pan on an empty chart moves its placeholder 0..1 axis; ignore it, or data arriving next would stay hidden
  readonly chartOptions = buildBaseOptions({ onZoom: () => this.zoomed.set(this.hasData()) });
  readonly chartPlugins = [cursorPlugin];

  constructor() {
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
      this.lineOf.clear();
      this.datasets.clear();
      this.timeRangeMs = undefined;
      // A zoom window from the old data would leave the new data off-screen
      untracked(() => this.resetZoom());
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

    const series = Array.from(this.data.values()).filter((points) => points.length > 0);
    const hasData = series.length > 0;
    this.hasData.set(hasData);
    // Hidden with no data (the empty state says why), but kept when every series is hidden from the legend,
    // which 'auto' would also blank. Per-series axes stay 'auto' so a hidden series takes its axis with it.
    const x = scales['x']!;
    x.display = hasData;
    if (!multipleYAxes) scales['y']!.display = hasData;

    // The x window: the live range back from the latest point in real-time mode, all data in historical mode, and
    // never under MIN_X_RANGE_MS (Chart.js would pad a lone point by 5% of its epoch value). Set as the scale's
    // min/max rather than left to Chart.js: the y-axes fit, and decimation runs, only within those. Held while zoomed
    // or mid-gesture, where a drag-zoom box maps to the times under it on release.
    if (!this.zoomed() && !chart.isZoomingOrPanning()) {
      // Series are kept sorted by x, so their ends bound the data
      const max = Math.max(...series.map((points) => points.at(-1)!.x));
      const min = Math.min(...series.map((points) => points[0].x));
      const range = Math.max(this.liveRangeMs() ?? max - min, MIN_X_RANGE_MS);
      x.min = hasData ? max - range : undefined;
      x.max = hasData ? max : undefined;
    }

    chart.update('none');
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
        this.lineOf.set(seriesLabel, { topic: info.label, index: i });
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

  /** Zooms the x-axis about its centre; like a drag-zoom, this stops the live window from following (onZoom). */
  private zoomBy(factor: number): void {
    this.chart?.zoom({ x: factor }, 'none');
  }

  /** Downloads the series shown (not hidden from the legend) as CSV, at full resolution, not the decimated points drawn. */
  saveCsv = () => {
    const url = URL.createObjectURL(new Blob([buildCsv(this.shownSeries())], { type: 'text/csv' }));
    download(url, 'csv');
    // Released once the click has handed the file to the browser's download
    setTimeout(() => URL.revokeObjectURL(url));
  };

  /**
   * Copies a link that carries the series shown, so it redraws with no database behind it. Downsampled, keeping each
   * stretch's extremes, when full resolution would make the link too long to paste. Where the clipboard fails, shows
   * the link in a field to copy by hand.
   */
  copyLink = async () => {
    this.linkToCopy.set(undefined);
    const series = Array.from(this.shownSeries(), ([label, points]) => ({ ...this.lineOf.get(label)!, points }));
    const fitting = encodeGraphSnapshotToFit({ title: this.title(), savedAt: Date.now(), series }, MAX_LINK_PAYLOAD);
    const copied = writeClipboard(fitting.then(({ encoded }) => buildGraphLink(location.href, encoded)));
    let fit: Awaited<typeof fitting>;
    try {
      fit = await fitting;
    } catch {
      this.toastService.add({
        severity: 'error',
        summary: 'Too many lines',
        detail: "They don't fit in a link, even cut to a few points each. Hide some and copy again."
      });
      return;
    }
    const { encoded, maxPointsPerSeries } = fit;
    const size = `${encoded.length.toLocaleString()} characters`;
    const detail = maxPointsPerSeries === undefined ? size : `${size}, at most ${maxPointsPerSeries} points per line`;
    if (await copied) {
      this.toastService.add({ severity: 'success', summary: 'Link copied', detail });
      return;
    }
    this.linkToCopy.set(buildGraphLink(location.href, encoded));
    this.focusAfterRender(
      () => this.linkField()?.nativeElement,
      (field) => (field as HTMLInputElement).select()
    );
    this.toastService.add({
      severity: 'warn',
      summary: "Couldn't copy the link",
      detail: `Copy it from the field. ${detail}`
    });
  };

  /** Hides the link field, back to the Copy Link button. */
  closeLinkField = () => {
    this.linkToCopy.set(undefined);
    this.focusAfterRender(() =>
      Array.from(this.host.nativeElement.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Copy Link')
    );
  };

  /** The series shown, leaving out those hidden from the legend. */
  private shownSeries(): Map<string, GraphData[]> {
    const { chart } = this;
    // Datasets follow the data's order; a series added since the last frame has none yet, and isn't hidden
    return new Map(
      Array.from(this.data).filter((_, i) => !chart || i >= chart.data.datasets.length || chart.isDatasetVisible(i))
    );
  }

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
    context.drawImage(chart.canvas, 0, 0);
    download(image.toDataURL('image/png'), 'png');
  };

  resetRange() {
    this.timeRangeMs = undefined;
    this.resetZoom();
  }
}
