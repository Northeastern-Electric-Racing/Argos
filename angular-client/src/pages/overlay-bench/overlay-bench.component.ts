import { afterNextRender, ChangeDetectionStrategy, Component, inject, OnDestroy, signal, viewChild } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import CustomGraphComponent from 'src/pages/graph-page/graph/graph.component';
import { SavedLayerStats } from 'src/pages/graph-page/graph/saved-layer';
import { SavedGraph } from 'src/pages/graph-page/graph/saved-layer.utils';
import { GraphData, ObservableGraphInfo } from 'src/utils/types.utils';
import { BENCH_TOPICS, benchValue, buildBenchSavedGraph, SAMPLE_PERIOD_MS, SAVED_WINDOW_MS } from './overlay-bench.utils';

/** What bench/overlay-bench.mjs drives: the graph's own zoom and pan, through chartjs-plugin-zoom. */
interface OverlayBench {
  /** Zooms in about the saved graph's start, `factor` times (2 shows half the time). */
  zoom(factor: number): void;
  /** Pans by `ms` (positive shows later times). */
  pan(ms: number): void;
  reset(): void;
  stats(): { liveValues: number; savedLayer?: SavedLayerStats };
}

declare global {
  interface Window {
    overlayBench?: OverlayBench;
  }
}

/**
 * Dev-only benchmark page for the saved-graph overlay spikes (#842): the real graph in live mode, fed ten synthetic
 * topics at 100 Hz, with `?saved=1` adding a 20-minute saved graph of the same topics under them.
 */
@Component({
  selector: 'overlay-bench',
  template: `<graph
    class="min-h-0 flex-auto"
    [realTime]="true"
    [valuesSubject]="topics"
    [graphConfig]="config"
    [xWindow]="xWindow()"
    [savedGraph]="savedGraph()"
  />`,
  host: { class: 'flex h-[calc(100vh-60px)] flex-col p-4' },
  imports: [CustomGraphComponent],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export default class OverlayBenchComponent implements OnDestroy {
  private readonly withSaved = inject(ActivatedRoute).snapshot.queryParamMap.get('saved') === '1';
  private readonly graph = viewChild.required(CustomGraphComponent);
  private feed: ReturnType<typeof setInterval> | undefined;
  private liveValues = 0;

  // The same per-topic series the graph page builds for live values
  readonly topics: ObservableGraphInfo[] = BENCH_TOPICS.map((label) => ({
    label,
    updates: new BehaviorSubject<GraphData[][]>([])
  }));
  // Live points stay for the whole saved window, rather than the live window's usual 30 s
  readonly config = { maxPoints: 1000, yMin: null, yMax: null, rangeMode: 'time' as const, timeRangeMs: SAVED_WINDOW_MS };
  readonly xWindow = signal<{ min: number; max: number } | undefined>(undefined);
  readonly savedGraph = signal<SavedGraph | undefined>(undefined);

  constructor() {
    afterNextRender(() => {
      // Built before the start is taken, so the saved graph's first point is the moment live plotting starts
      const saved = this.withSaved ? buildBenchSavedGraph(0) : undefined;
      const start = Date.now();
      this.xWindow.set({ min: start, max: start + SAVED_WINDOW_MS });
      this.savedGraph.set(saved && { ...saved, start });
      this.feed = setInterval(() => {
        const now = Date.now();
        this.topics.forEach((topic, i) => topic.updates.next([[{ x: now, y: benchValue(i, now - start) }]]));
        this.liveValues += this.topics.length;
      }, SAMPLE_PERIOD_MS);

      const graph = this.graph();
      window.overlayBench = {
        // About the saved graph's start, where the live lines grow, so they stay in view when zoomed
        zoom: (factor) => graph.magnify(factor, start),
        pan: (ms) => graph.panByMs(ms),
        reset: () => graph.resetZoom(),
        stats: () => ({ liveValues: this.liveValues, savedLayer: graph.savedLayerStats() })
      };
      const waitForFirstDraw = () => {
        const drawn = this.withSaved ? (graph.savedLayerStats()?.draws ?? 0) > 0 : graph.hasData();
        if (drawn) document.body.dataset['ready'] = '1';
        else requestAnimationFrame(waitForFirstDraw);
      };
      requestAnimationFrame(waitForFirstDraw);
    });
  }

  ngOnDestroy(): void {
    clearInterval(this.feed);
    delete window.overlayBench;
    delete document.body.dataset['ready'];
  }
}
