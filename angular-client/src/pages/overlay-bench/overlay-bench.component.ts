import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  signal,
  viewChild
} from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import { Chart } from 'chart.js';
import CustomGraphComponent from 'src/pages/graph-page/graph/graph.component';
import { SavedChartDraw } from 'src/pages/graph-page/graph/saved-chart.utils';
import { createOpenSavedGraphs, OpenSavedGraphs } from 'src/pages/graph-page/saved-graphs/open-saved-graphs';
import { timeColumn, valueColumn } from 'src/pages/graph-page/saved-graphs/packed-columns.utils';
import { packSavedGraph, unpackSavedGraph } from 'src/pages/graph-page/saved-graphs/saved-graph-file.utils';
import SavedGraphsBarComponent from 'src/pages/graph-page/saved-graphs/saved-graphs-bar/saved-graphs-bar.component';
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
import { syntheticRun } from './synthetic-run.utils';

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

/** The live topic over the saved Runs of `?runs=`. */
const LIVE_TOPIC = 'VCU/CarState/speed';

/** A synthetic Run as opening its packed file gives it. */
async function openRun(run: number): Promise<Parameters<OpenSavedGraphs['add']>[0][number]> {
  const series = syntheticRun(run).map(({ topic, unit, times, values }) => {
    return { topic, unit, lines: [{ times: timeColumn(times), values: valueColumn(values) }] };
  });
  const file = await packSavedGraph({ name: `Run ${run}`, source: `Run #${run}`, savedAt: Date.now(), series });
  return { graph: await unpackSavedGraph(file), bytes: file.length };
}

/**
 * Dev-only benchmark page for the graph-overlay spikes (#1090-#1093, #1099): the real graph in live mode, fed 10 synthetic
 * topics at 100 Hz through the per-topic series the graph page builds, over a 20-minute saved graph (`?saved=1`).
 * `?runs=5` instead opens that many synthetic Runs from packed files (#1137), under one of their topics live, to try
 * several at once with no scylla-server.
 */
@Component({
  selector: 'overlay-bench',
  host: { class: 'block h-[calc(100vh-60px)] p-4' },
  imports: [CustomGraphComponent, SavedGraphsBarComponent],
  templateUrl: './overlay-bench.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export default class OverlayBenchComponent {
  private graph = viewChild.required(CustomGraphComponent);
  private readonly start = Date.now();
  private next = this.start;
  private stats = noStats();

  private readonly query = inject(ActivatedRoute).snapshot.queryParamMap;
  readonly runs = Number(this.query.get('runs') ?? 0);
  readonly savedRuns = createOpenSavedGraphs();
  readonly topicColors = signal<ReadonlyMap<string, string>>(new Map());
  /** The next Run after the saved ones, for its live topic to replay. */
  private readonly liveRun = this.runs
    ? syntheticRun(this.runs + 1).find(({ topic }) => topic === LIVE_TOPIC)!.values
    : undefined;

  readonly topics: ObservableGraphInfo[] = Array.from({ length: this.runs ? 1 : BENCH_TOPICS }, (_, i) => ({
    label: this.runs ? LIVE_TOPIC : benchTopic(i),
    updates: new BehaviorSubject<GraphData[][]>([])
  }));
  private readonly benchGraph = this.query.get('saved') === '1' ? buildSavedGraph(this.start) : [];
  readonly savedGraph = computed(() => (this.runs ? this.savedRuns.series() : this.benchGraph));
  // The saved graph's span, with or without it, so A/B runs plot the same axes
  private readonly benchWindow = { min: this.start, max: this.start + SAVED_DURATION_MS };
  readonly xWindow = computed(() => this.savedRuns.xWindow() ?? this.benchWindow);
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
      }
    };
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      delete window.overlayBench;
      delete document.body.dataset['ready'];
    });
    if (this.runs) void this.openRuns();
    else if (!this.benchGraph.length) afterNextRender(() => requestAnimationFrame(() => this.ready()));
  }

  restart(): void {
    this.savedRuns.startAt.set(this.next);
  }

  private async openRuns(): Promise<void> {
    const opened = [];
    for (let run = 1; run <= this.runs; run++) opened.push(await openRun(run));
    this.restart();
    this.savedRuns.add(opened, [LIVE_TOPIC]);
  }

  savedChartDrawn({ totalMs, chartMs, colors }: SavedChartDraw): void {
    this.topicColors.set(colors);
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
      this.topics.forEach((topic, i) => topic.updates.next([[{ x: t, y: this.liveValue(i, t) }]]));
      this.next = t + BENCH_PERIOD_MS;
    }
  }

  /** With saved Runs, the live Run starts where they are lined up, so again on each restart. */
  private liveValue(topic: number, time: number): number {
    if (!this.liveRun) return benchValue(topic, time);
    const elapsed = time - (this.savedRuns.startAt() ?? this.start);
    return this.liveRun[Math.floor(elapsed / BENCH_PERIOD_MS) % this.liveRun.length];
  }
}
