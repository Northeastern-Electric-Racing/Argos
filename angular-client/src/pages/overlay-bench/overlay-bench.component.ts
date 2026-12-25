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
  buildSavedGraph,
  DENSE_DATA,
  dueTimes,
  LAPS_DATA,
  misalignmentPx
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
};

type SavedLayerStats = {
  drawMs: number[];
  scriptMs: number[];
  lagsMs: number[];
  misalignPx: number[];
  misalignNowPx?: number | null;
};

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
 * topics at 100 Hz through the per-topic series the graph page builds, over a 20-minute saved graph (`?saved=1`), or
 * several (`?saved=5`, #1141). `?topics=2` cuts the topics down to a number people would compare Runs by, and
 * `?data=laps` plots three minutes of laps, smooth enough to follow, rather than the shared load.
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
  private readonly params = inject(ActivatedRoute).snapshot.queryParamMap;

  private readonly data = this.params.get('data') === 'laps' ? LAPS_DATA : DENSE_DATA;

  readonly topics: ObservableGraphInfo[] = Array.from({ length: this.countParam('topics') ?? BENCH_TOPICS }, (_, i) => ({
    label: benchTopic(i),
    updates: new BehaviorSubject<GraphData[][]>([])
  }));
  readonly savedGraphs = Array.from({ length: this.countParam('saved') ?? 0 }, (_, run) =>
    buildSavedGraph(this.start, run, this.topics.length, this.data)
  );
  // The saved graph's span, with or without it, so A/B runs plot the same axes
  readonly xWindow = { min: this.start, max: this.start + this.data.durationMs };
  readonly config = {
    maxPoints: 1000,
    yMin: null,
    yMax: null,
    rangeMode: 'time' as const,
    timeRangeMs: this.data.durationMs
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
    if (!this.savedGraphs.length) afterNextRender(() => requestAnimationFrame(() => this.ready()));
  }

  savedChartDrawn({ totalMs, chartMs }: SavedChartDraw): void {
    this.stats.drawMs.push(totalMs);
    this.stats.scriptMs.push(chartMs);
    // Emitted from the live chart's update, after the saved chart was held to it and before either is presented
    this.stats.misalignPx.push(misalignmentNow() ?? Infinity);
    this.ready();
  }

  /** A whole number of at least 0 from the URL, or undefined. */
  private countParam(name: string): number | undefined {
    const count = Number(this.params.get(name) ?? NaN);
    return Number.isInteger(count) && count >= 0 ? count : undefined;
  }

  private ready(): void {
    document.body.dataset['ready'] = '1';
  }

  private feed(): void {
    for (const t of dueTimes(this.next, Date.now())) {
      this.topics.forEach((topic, i) => topic.updates.next([[{ x: t, y: this.data.live(i, t, this.start) }]]));
      this.next = t + BENCH_PERIOD_MS;
    }
  }
}
