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
  dueTimes,
  misalignmentPx,
  SAVED_DURATION_MS
} from './overlay-bench.utils';
import { BACKFILL_MS, buildTwoRuns, RUN_DURATION_MS, RunsCase } from './two-runs.utils';

/**
 * The harness for bench/overlay-bench.mjs, which zooms and pans with it through the live chart's zoom plugin, and
 * bench/offset-bench.mjs, which uses the page's own controls and only reads from here.
 */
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
  /** What the x-axis shows: its times (epoch ms) and the canvas pixels they are at. */
  xAxis(): { min: number; max: number; left: number; right: number };
  savedOffsetMs(): number;
  /** Adds up every time and value of the saved graph handed to the graph, to show that sliding it changes none. */
  savedChecksum(): number;
  /** With ?runs=, the offset that lines up the two launches: only for scoring, once the controls are done with. */
  answerMs?: number;
};

type SavedLayerStats = {
  drawMs: number[];
  scriptMs: number[];
  lagsMs: number[];
  misalignPx: number[];
  misalignNowPx?: number | null;
};

const noStats = (): SavedLayerStats => ({ drawMs: [], scriptMs: [], lagsMs: [], misalignPx: [] });

const chartOn = (canvas: string) => Chart.getChart(document.querySelector<HTMLCanvasElement>(`graph ${canvas}`) ?? '');
const liveChart = () => chartOn('canvas:not([data-layer])');

/** How far out of line the page's saved chart is with its live chart, or null without a saved chart. */
function misalignmentNow(offsetMs: number): number | null {
  const saved = chartOn('canvas[data-layer="saved"]');
  const live = liveChart();
  return saved && live ? misalignmentPx(saved, live, offsetMs) : null;
}

declare global {
  interface Window {
    overlayBench?: OverlayBench;
  }
}

/**
 * Dev-only benchmark page for the graph-overlay spikes (#1090-#1093, #1099): the real graph in live mode, fed 10 synthetic
 * topics at 100 Hz through the per-topic series the graph page builds, over a 20-minute saved graph (`?saved=1`). Or,
 * with `?runs=clean` or `?runs=messy` (and `&seed=<n>` for others), two Runs that don't line up (see buildTwoRuns).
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
  private readonly runsCase = this.params.get('runs') as RunsCase | null;
  private readonly start = Date.now() - (this.runsCase ? BACKFILL_MS : 0);
  private readonly runs = this.runsCase
    ? buildTwoRuns(this.runsCase, Number(this.params.get('seed') ?? 1), this.start)
    : undefined;
  private readonly live = this.runs?.live ?? benchValue;
  private readonly durationMs = this.runs ? RUN_DURATION_MS : SAVED_DURATION_MS;
  private next = this.start;
  private stats = noStats();

  readonly topics: ObservableGraphInfo[] = (
    this.runs?.topics ?? Array.from({ length: BENCH_TOPICS }, (_, i) => benchTopic(i))
  ).map((label) => ({ label, updates: new BehaviorSubject<GraphData[][]>([]) }));
  readonly savedGraph = this.runs?.saved ?? (this.params.get('saved') === '1' ? buildSavedGraph(this.start) : []);
  // The saved graph's span, with or without it, so A/B runs plot the same axes
  readonly xWindow = { min: this.start, max: this.start + this.durationMs };
  readonly config = {
    maxPoints: 1000,
    yMin: null,
    yMax: null,
    rangeMode: 'time' as const,
    timeRangeMs: this.durationMs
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
        return { ...this.stats, misalignNowPx: misalignmentNow(this.graph().savedOffsetMs()) };
      },
      xAxis: () => {
        const { scales, chartArea } = liveChart()!;
        return { min: scales['x'].min, max: scales['x'].max, left: chartArea.left, right: chartArea.right };
      },
      savedOffsetMs: () => this.graph().savedOffsetMs(),
      savedChecksum: () =>
        this.savedGraph.reduce(
          (sum, { times, values }) => times.reduce((total, t, i) => total + (t - this.start) * (i + 1) + values[i], sum),
          0
        ),
      answerMs: this.runs?.gapMs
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
    this.stats.misalignPx.push(misalignmentNow(this.graph().savedOffsetMs()) ?? Infinity);
    this.ready();
  }

  private ready(): void {
    document.body.dataset['ready'] = '1';
  }

  private feed(): void {
    for (const t of dueTimes(this.next, Date.now())) {
      this.topics.forEach((topic, i) => topic.updates.next([[{ x: t, y: this.live(i, t) }]]));
      this.next = t + BENCH_PERIOD_MS;
    }
  }
}
