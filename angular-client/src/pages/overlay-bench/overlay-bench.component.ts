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
import { buildTwoRuns, RUN_TOPICS, RUNS_KINDS, RunsKind, SAVED_RUN_MS } from './two-runs.utils';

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
  /**
   * With `?runs=`, how far after the live launch the saved one is drawn (ms), read off the two charts' scales. Only for
   * scoring a run afterwards: a script that lines the Runs up must not look at it.
   */
  launchErrorMs(): number | null;
};

type SavedLayerStats = {
  drawMs: number[];
  scriptMs: number[];
  lagsMs: number[];
  misalignPx: number[];
  misalignNowPx?: number | null;
};

const noStats = (): SavedLayerStats => ({ drawMs: [], scriptMs: [], lagsMs: [], misalignPx: [] });

/** The page's saved and live charts, or null without a saved chart. */
function charts(): { saved: Chart; live: Chart } | null {
  const savedCanvas = document.querySelector<HTMLCanvasElement>('graph canvas[data-layer="saved"]');
  const liveCanvas = document.querySelector<HTMLCanvasElement>('graph canvas:not([data-layer])');
  const saved = savedCanvas && Chart.getChart(savedCanvas);
  const live = liveCanvas && Chart.getChart(liveCanvas);
  return saved && live ? { saved, live } : null;
}

declare global {
  interface Window {
    overlayBench?: OverlayBench;
  }
}

/**
 * Dev-only benchmark page for the graph-overlay spikes (#1090-#1093, #1099): the real graph in live mode, fed 10 synthetic
 * topics at 100 Hz through the per-topic series the graph page builds, over a 20-minute saved graph (`?saved=1`). Or,
 * for the graph-alignment spikes, a live Run over a saved one that launches at another moment: `?runs=clean`, `messy` or
 * `false-start` (see buildTwoRuns), with `seed=<n>` for another pair and `launch=<s>` for when the live car launches.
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
  private readonly runs = this.buildRuns();
  private readonly spanMs = this.runs ? SAVED_RUN_MS : SAVED_DURATION_MS;

  readonly topics: ObservableGraphInfo[] = (this.runs
    ? RUN_TOPICS.map(({ name }) => name)
    : Array.from({ length: BENCH_TOPICS }, (_, i) => benchTopic(i))
  ).map((label) => ({ label, updates: new BehaviorSubject<GraphData[][]>([]) }));
  readonly savedGraph = this.runs?.savedGraph ?? (this.params.get('saved') === '1' ? buildSavedGraph(this.start) : []);
  readonly liveStart = this.start;
  // The saved graph's span, with or without it, so A/B runs plot the same axes
  readonly xWindow = { min: this.start, max: this.start + this.spanMs };
  readonly config = {
    maxPoints: 1000,
    yMin: null,
    yMax: null,
    rangeMode: 'time' as const,
    timeRangeMs: this.spanMs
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
        return { ...this.stats, misalignNowPx: this.misalignmentNow() };
      },
      launchErrorMs: () => this.launchErrorMs()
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
    this.stats.misalignPx.push(this.misalignmentNow() ?? Infinity);
    this.ready();
  }

  private buildRuns() {
    const kind = this.params.get('runs') ?? '';
    if (!RUNS_KINDS.includes(kind)) return undefined;
    return buildTwoRuns({
      kind: kind as RunsKind,
      seed: Number(this.params.get('seed') ?? 1),
      liveStart: this.start,
      liveLaunchMs: Number(this.params.get('launch') ?? 15) * 1_000
    });
  }

  /** How far out of line the saved chart is with the live chart. */
  private misalignmentNow(): number | null {
    const drawn = charts();
    return drawn && misalignmentPx(drawn.saved, drawn.live, this.graph().savedOffsetMs);
  }

  private launchErrorMs(): number | null {
    const drawn = charts();
    if (!drawn || !this.runs) return null;
    const { saved, live } = this.runs.launches;
    const px = drawn.saved.scales['x'].getPixelForValue(saved[0]);
    return (drawn.live.scales['x'].getValueForPixel(px) ?? NaN) - live[0];
  }

  private ready(): void {
    document.body.dataset['ready'] = '1';
  }

  private feed(): void {
    const { runs } = this;
    if (runs) {
      const now = Date.now();
      this.topics.forEach((topic, i) =>
        runs.liveSamples(i, this.next, now).forEach((point) => topic.updates.next([[point]]))
      );
      this.next = now;
      return;
    }
    for (const t of dueTimes(this.next, Date.now())) {
      this.topics.forEach((topic, i) => topic.updates.next([[{ x: t, y: benchValue(i, t) }]]));
      this.next = t + BENCH_PERIOD_MS;
    }
  }
}
