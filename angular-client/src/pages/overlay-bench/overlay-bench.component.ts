import { afterNextRender, ChangeDetectionStrategy, Component, DestroyRef, inject, signal, viewChild } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { Chart } from 'chart.js';
import CustomGraphComponent from 'src/pages/graph-page/graph/graph.component';
import { SavedChartDraw, SavedSeries } from 'src/pages/graph-page/graph/saved-chart.utils';
import { GraphData, ObservableGraphInfo } from 'src/utils/types.utils';
import {
  BENCH_PERIOD_MS,
  BENCH_TOPICS,
  benchTopic,
  benchValue,
  buildSavedGraph,
  buildSavedLaunch,
  dueTimes,
  launchValue,
  misalignmentPx,
  SAVED_DURATION_MS,
  SAVED_LAUNCH_MS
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
   * is drawn in the same task as the live update that moved the view, so the two commit in the same frame.
   * misalignPx: how far out of line with the live chart each redraw left it (see misalignmentPx); misalignNowPx: how
   * far it is now, between redraws, as a live frame that moved the view without one would leave it.
   */
  savedLayerStats(reset?: boolean): SavedLayerStats;
  /** Slides the saved graph along the time axis, as every graph-alignment spike's control does in the end. */
  setOffset(ms: number): void;
  /** The alignment task (?late=): where each Run's launch is drawn now, and how far apart they are (ms, saved - live). */
  alignment(): Alignment | null;
};

/** A point on the page, in client px. */
type PagePoint = { x: number; y: number };
type Alignment = { offsetMs: number; errorMs: number; savedLaunch: PagePoint; liveLaunch: PagePoint };

type SavedLayerStats = {
  drawMs: number[];
  scriptMs: number[];
  lagsMs: number[];
  misalignPx: number[];
  misalignNowPx?: number | null;
};

/** About half of the launch's 0.4 s rise: 1 - exp(-t / 0.4) = 0.5. */
const HALF_RISE_MS = 277;

const noStats = (): SavedLayerStats => ({ drawMs: [], scriptMs: [], lagsMs: [], misalignPx: [] });

/** How far out of line the page's saved chart is with its live chart, or null without a saved chart. */
function misalignmentNow(): number | null {
  const savedCanvas = document.querySelector<HTMLCanvasElement>('graph canvas[data-layer="saved"]');
  const liveCanvas = document.querySelector<HTMLCanvasElement>('graph canvas:not([data-layer])');
  const saved = savedCanvas && Chart.getChart(savedCanvas);
  const live = liveCanvas && Chart.getChart(liveCanvas);
  return saved && live ? misalignmentPx(saved, live) : null;
}

declare global {
  interface Window {
    overlayBench?: OverlayBench;
  }
}

/**
 * Dev-only benchmark page for the graph-overlay spikes (#1090-#1093, #1099): the real graph in live mode, fed 10 synthetic
 * topics at 100 Hz through the per-topic series the graph page builds, over a 20-minute saved graph (`?saved=1`).
 * `?late=<ms>` sets the alignment task (#1133-#1136): two Runs with a clear launch, the live one that much later into its
 * graph than the saved one; `&blip=1` adds a throttle blip before the live launch.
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
  private readonly start = Date.now();
  private next = this.start;
  private stats = noStats();

  readonly topics: ObservableGraphInfo[] = Array.from({ length: BENCH_TOPICS }, (_, i) => ({
    label: benchTopic(i),
    updates: new BehaviorSubject<GraphData[][]>([])
  }));
  private readonly params = inject(ActivatedRoute).snapshot.queryParamMap;
  private readonly lateMs = this.params.has('late') ? Number(this.params.get('late')) : undefined;
  private readonly liveLaunch = this.start + SAVED_LAUNCH_MS + (this.lateMs ?? 0);
  private readonly liveRun = { scale: 1.05, blip: this.params.get('blip') === '1' };
  readonly savedOffsetMs = signal(0);
  readonly savedGraph = this.buildSaved();
  // The saved graph's span, with or without it, so A/B runs plot the same axes
  readonly xWindow = { min: this.start, max: this.start + SAVED_DURATION_MS };
  readonly config = {
    maxPoints: 1000,
    yMin: null,
    yMax: null,
    rangeMode: 'time' as const,
    timeRangeMs: SAVED_DURATION_MS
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
      },
      setOffset: (ms) => this.savedOffsetMs.set(ms),
      alignment: () => this.alignment()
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

  private buildSaved(): SavedSeries[] {
    if (this.lateMs !== undefined) return buildSavedLaunch(this.start);
    return this.params.get('saved') === '1' ? buildSavedGraph(this.start) : [];
  }

  /** Each launch half way up T0's rise, where the eye matches the two, from the charts as drawn. */
  private alignment(): Alignment | null {
    const canvas = document.querySelector<HTMLCanvasElement>('graph canvas:not([data-layer])');
    const chart = canvas && Chart.getChart(canvas);
    if (this.lateMs === undefined || !chart) return null;
    const { left, top } = canvas.getBoundingClientRect();
    const { x, y } = chart.scales;
    const offsetMs = this.savedOffsetMs();
    const savedLaunch = this.start + SAVED_LAUNCH_MS + offsetMs;
    const at = (launch: number) => ({
      x: left + x.getPixelForValue(launch + HALF_RISE_MS),
      y: top + y.getPixelForValue(launchValue(0, HALF_RISE_MS, { scale: 1, blip: false }))
    });
    return {
      offsetMs,
      errorMs: savedLaunch - this.liveLaunch,
      savedLaunch: at(savedLaunch),
      liveLaunch: at(this.liveLaunch)
    };
  }

  private liveValue(i: number, t: number): number {
    return this.lateMs === undefined ? benchValue(i, t) : launchValue(i, t - this.liveLaunch, this.liveRun);
  }

  private ready(): void {
    document.body.dataset['ready'] = '1';
  }

  private feed(): void {
    for (const t of dueTimes(this.next, Date.now())) {
      this.topics.forEach((topic, i) => topic.updates.next([[{ x: t, y: this.liveValue(i, t) }]]));
      this.next = t + BENCH_PERIOD_MS;
    }
  }
}
