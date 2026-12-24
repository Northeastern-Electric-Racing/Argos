import { afterNextRender, ChangeDetectionStrategy, Component, DestroyRef, inject, viewChild } from '@angular/core';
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
  dueTimes,
  misalignmentPx,
  SAVED_DURATION_MS
} from './overlay-bench.utils';
import { buildRunPair, RUN_TOPICS } from './two-runs.utils';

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
  /** With `?runs=`, how much later the saved graph should be drawn; to score a match with, never to make one. */
  trueShiftMs?: number;
  /** A SHA-256 of every saved time and value, to show that nothing changed them. */
  savedDigest(): Promise<string>;
};

type SavedLayerStats = {
  drawMs: number[];
  scriptMs: number[];
  lagsMs: number[];
  misalignPx: number[];
  misalignNowPx?: number | null;
};

/** How long a pair of Runs has been plotting live when the page opens, so both launches are there to match. */
const PLOTTED_MS = 120_000;

async function digest(saved: readonly SavedSeries[]): Promise<string> {
  const bytes = await new Blob(saved.flatMap(({ times, values }) => [times.slice(), values.slice()])).arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

const noStats = (): SavedLayerStats => ({ drawMs: [], scriptMs: [], lagsMs: [], misalignPx: [] });

/** How far out of line the page's saved chart is with its live chart, `shiftMs` apart, or null without a saved chart. */
function misalignmentNow(shiftMs: number): number | null {
  const savedCanvas = document.querySelector<HTMLCanvasElement>('graph canvas[data-layer="saved"]');
  const liveCanvas = document.querySelector<HTMLCanvasElement>('graph canvas:not([data-layer])');
  const saved = savedCanvas && Chart.getChart(savedCanvas);
  const live = liveCanvas && Chart.getChart(liveCanvas);
  return saved && live ? misalignmentPx(saved, live, shiftMs) : null;
}

declare global {
  interface Window {
    overlayBench?: OverlayBench;
  }
}

/**
 * Dev-only benchmark page for the graph-overlay spikes (#1090-#1093, #1099): the real graph in live mode, fed 10 synthetic
 * topics at 100 Hz through the per-topic series the graph page builds, over a 20-minute saved graph (`?saved=1`). With
 * `?runs=clean` or `?runs=messy` too, the two are Runs that don't line up (see buildRunPair), another pair for each `&seed=`.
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
  private readonly runs = this.params.get('runs');
  private readonly start = Date.now() - (this.runs ? PLOTTED_MS : 0);
  private readonly pair = this.runs
    ? buildRunPair(this.runs === 'messy' ? 'messy' : 'clean', Number(this.params.get('seed') ?? 1), this.start)
    : undefined;
  private next = this.start + (this.runs ? PLOTTED_MS : 0);
  private stats = noStats();

  readonly topics: ObservableGraphInfo[] = Array.from({ length: BENCH_TOPICS }, (_, i) => ({
    label: this.pair ? RUN_TOPICS[i] : benchTopic(i),
    updates: new BehaviorSubject<GraphData[][]>([this.liveData(i, dueTimes(this.start, this.next - BENCH_PERIOD_MS))])
  }));
  readonly savedGraph = this.params.get('saved') === '1' ? this.pair?.saved ?? buildSavedGraph(this.start) : [];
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
        return { ...this.stats, misalignNowPx: misalignmentNow(this.graph().savedShiftMs()) };
      },
      trueShiftMs: this.pair?.trueShiftMs,
      savedDigest: () => digest(this.savedGraph)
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
    this.stats.misalignPx.push(misalignmentNow(this.graph().savedShiftMs()) ?? Infinity);
    this.ready();
  }

  private ready(): void {
    document.body.dataset['ready'] = '1';
  }

  private feed(): void {
    for (const t of dueTimes(this.next, Date.now())) {
      this.topics.forEach((topic, i) => topic.updates.next([this.liveData(i, [t])]));
      this.next = t + BENCH_PERIOD_MS;
    }
  }

  /** The live points of topic `i` at `times`, without those a pair of Runs drops. */
  private liveData(i: number, times: number[]): GraphData[] {
    return times.flatMap((x) => {
      const y = this.pair ? this.pair.liveValue(i, x - this.start) : benchValue(i, x);
      return y === null ? [] : [{ x, y }];
    });
  }
}
