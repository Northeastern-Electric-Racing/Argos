import { afterNextRender, ChangeDetectionStrategy, Component, DestroyRef, inject, viewChild } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { Chart } from 'chart.js';
import CustomGraphComponent from 'src/pages/graph-page/graph/graph.component';
import { SavedChartDraw } from 'src/pages/graph-page/graph/saved-chart.utils';
import { GraphData, ObservableGraphInfo } from 'src/utils/types.utils';
import {
  BENCH_PERIOD_MS,
  BENCH_TOPICS,
  benchTopic,
  benchValue,
  buildSavedGraph,
  DrawnChart,
  dueTimes,
  largestMisalignmentPx,
  SAVED_DURATION_MS,
  swingValue
} from './overlay-bench.utils';

/** The harness bench/overlay-bench.mjs drives: zoom and pan through the live chart's zoom plugin. */
type OverlayBench = {
  /** Zooms in about the saved graph's start to 1/factor of the time shown. */
  zoom(factor: number): void;
  pan(ms: number): void;
  reset(): void;
  /**
   * The saved chart's redraws since the last reset (`true` resets), for the harness' savedLayer section, to show it
   * redraws on view changes only and what each costs. drawMs: thinning plus Chart.js's update and draw calls, all on
   * the main thread, in the live chart's update; scriptMs: Chart.js's part alone. lagsMs stays empty: the saved chart
   * is moved in the same task as the live update that moved the view, so the two commit in the same frame.
   * misalignPx: how far out of line with the live chart each redraw left it (see largestMisalignmentPx);
   * misalignNowPx: how far it is now, between redraws, as a live frame that moved the view without one leaves it.
   */
  savedLayerStats(reset?: boolean): SavedLayerStats;
};

type SavedLayerStats = {
  drawMs: number[];
  scriptMs: number[];
  lagsMs: number[];
  misalignPx: number[];
  misalignNowPx?: number | null;
};

const noStats = (): SavedLayerStats => ({ drawMs: [], scriptMs: [], lagsMs: [], misalignPx: [] });

/** A chart's scales, and its canvas's box on the page as laid out, transforms included. */
function drawnChart(canvas: HTMLCanvasElement): DrawnChart | undefined {
  const chart = Chart.getChart(canvas);
  return chart && { scales: chart.scales, width: chart.width, height: chart.height, box: canvas.getBoundingClientRect() };
}

/**
 * How far out of line the saved chart on the page is with its live chart, or null without one. Read from the page, not
 * from the graph, so it measures #1099's one canvas and #1142's sliding tiles alike.
 */
function misalignmentNow(): number | null {
  const canvases = Array.from(document.querySelectorAll<HTMLCanvasElement>('graph canvas'));
  const isSaved = (canvas: HTMLCanvasElement) => canvas.closest('[data-layer="saved"]') !== null;
  const [live] = canvases.filter((canvas) => !isSaved(canvas)).map(drawnChart);
  const saved = canvases
    .filter((canvas) => isSaved(canvas) && canvas.checkVisibility({ visibilityProperty: true }))
    .flatMap((canvas) => drawnChart(canvas) ?? []);
  return live && saved.length ? largestMisalignmentPx(saved, live) : null;
}

declare global {
  interface Window {
    overlayBench?: OverlayBench;
  }
}

/**
 * Dev-only benchmark page for the graph-overlay spikes (#1090-#1093, #1099, #1142): the real graph in live mode, fed 10
 * synthetic topics at 100 Hz through the per-topic series the graph page builds, over a 20-minute saved graph
 * (`?saved=1`). The time window is the saved graph's 20 minutes, or, with `&window=<seconds>`, that long and scrolling
 * to end at the newest point, as on the graph page. `&swing=1` grows and shrinks the lines, so scrolling keeps
 * changing the y range too; `&axes=multi` gives each topic its own y-axis.
 */
@Component({
  selector: 'overlay-bench',
  host: { class: 'block h-[calc(100vh-60px)] p-4' },
  imports: [CustomGraphComponent],
  templateUrl: './overlay-bench.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export default class OverlayBenchComponent {
  private graph = viewChild.required(CustomGraphComponent);
  private readonly params = inject(ActivatedRoute).snapshot.queryParamMap;
  private readonly start = Date.now();
  private next = this.start;
  private stats = noStats();

  readonly topics: ObservableGraphInfo[] = Array.from({ length: BENCH_TOPICS }, (_, i) => ({
    label: benchTopic(i),
    updates: new BehaviorSubject<GraphData[][]>([])
  }));
  private readonly valueAt = this.params.get('swing') === '1' ? swingValue : benchValue;
  readonly savedGraph = this.params.get('saved') === '1' ? buildSavedGraph(this.start, this.valueAt) : [];
  /** The scrolling window's length, or 0 for a fixed one. */
  private readonly windowMs = Number(this.params.get('window') ?? 0) * 1000;
  // Fixed, the saved graph's span, with or without it, so A/B runs plot the same axes
  readonly xWindow = this.windowMs ? undefined : { min: this.start, max: this.start + SAVED_DURATION_MS };
  readonly multipleYAxes = this.params.get('axes') === 'multi';
  readonly config = {
    maxPoints: 1000,
    yMin: null,
    yMax: null,
    rangeMode: 'time' as const,
    timeRangeMs: this.windowMs || SAVED_DURATION_MS
  };

  constructor() {
    const timer = setInterval(() => this.feed(), BENCH_PERIOD_MS);
    window.overlayBench = {
      // The plugin's own amount scales the range by 2 - amount, so its zoom(2) would collapse it to the minimum. About
      // the saved graph's start, where the live lines grow, so they stay in view when zoomed.
      zoom: (factor) => this.graph().zoomBy(2 - 1 / factor, this.start),
      pan: (ms) => this.graph().panBy(ms),
      reset: () => this.graph().resetZoom(),
      savedLayerStats: (reset = false) => {
        if (reset) this.stats = noStats();
        return { ...this.stats, misalignNowPx: misalignmentNow() };
      }
    };
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      delete window.overlayBench;
      delete document.body.dataset['ready'];
    });
    if (!this.savedGraph.length) afterNextRender(() => requestAnimationFrame(() => this.ready()));
  }

  savedChartDrawn({ totalMs, chartMs }: SavedChartDraw): void {
    this.stats.drawMs.push(totalMs);
    this.stats.scriptMs.push(chartMs);
    // Emitted from the live chart's update, after the saved chart was held to it and before either is presented
    this.stats.misalignPx.push(misalignmentNow() ?? Infinity);
    this.ready();
  }

  private ready(): void {
    document.body.dataset['ready'] = '1';
  }

  private feed(): void {
    for (const t of dueTimes(this.next, Date.now())) {
      this.topics.forEach((topic, i) => topic.updates.next([[{ x: t, y: this.valueAt(i, t) }]]));
      this.next = t + BENCH_PERIOD_MS;
    }
  }
}
