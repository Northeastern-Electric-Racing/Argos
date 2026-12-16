import { afterNextRender, ChangeDetectionStrategy, Component, inject, OnDestroy, viewChild } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import CustomGraphComponent from 'src/pages/graph-page/graph/graph.component';
import { SavedLayerDrawn } from 'src/pages/graph-page/graph/saved-layer/saved-layer';
import { GraphData, ObservableGraphInfo } from 'src/utils/types.utils';
import {
  BENCH_PERIOD_MS,
  BENCH_TOPICS,
  benchTopicName,
  benchValue,
  buildSavedSeries,
  dueTicks,
  SAVED_DURATION_MS,
  zoomAmount
} from './overlay-bench.utils';

/** What the benchmark script (bench/overlay-bench.mjs) drives and reads. */
type OverlayBench = {
  /** Magnifies the x-axis about the saved graph's start, where the live lines grow, so they stay in view. */
  zoom(factor: number): void;
  /** Moves the x window `ms` later (earlier for negative). */
  pan(ms: number): void;
  reset(): void;
  /** The saved layer's draws (#1092's worker) since the last reset: each draw's times, and each view's lag. */
  savedLayerStats(reset?: boolean): BenchStats;
};

type BenchStats = { drawMs: number[]; scriptMs: number[]; lagsMs: number[] };
const emptyStats = (): BenchStats => ({ drawMs: [], scriptMs: [], lagsMs: [] });

declare global {
  interface Window {
    overlayBench?: OverlayBench;
  }
}

/**
 * Dev-only (not in the nav): the graph-overlay benchmark for #842's spikes. The real graph, live, fed ten synthetic
 * topics at 100 Hz through the same per-topic series the graph page builds, with `?saved=1` adding a 20-minute saved
 * graph of the same topics under them.
 */
@Component({
  selector: 'overlay-bench-page',
  host: { class: 'block h-[calc(100vh-60px)]' },
  imports: [CustomGraphComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <graph
      class="size-full"
      [realTime]="true"
      [valuesSubject]="topics"
      [graphConfig]="config"
      [xWindow]="xWindow"
      [savedSeries]="savedSeries"
      (savedLayerDrawn)="onSavedLayerDrawn($event)"
    />
  `
})
export default class OverlayBenchPageComponent implements OnDestroy {
  private graph = viewChild.required(CustomGraphComponent);
  private readonly withSaved = inject(ActivatedRoute).snapshot.queryParamMap.get('saved') === '1';
  /** When live plotting starts, which is the saved graph's first point. */
  private readonly start = Date.now();
  readonly topics: ObservableGraphInfo[] = Array.from({ length: BENCH_TOPICS }, (_, i) => ({
    label: benchTopicName(i),
    updates: new BehaviorSubject<GraphData[][]>([])
  }));
  // A live window as long as the saved graph, so no live point is trimmed
  readonly config = { maxPoints: 100, yMin: null, yMax: null, rangeMode: 'time' as const, timeRangeMs: SAVED_DURATION_MS };
  readonly xWindow = { min: this.start, max: this.start + SAVED_DURATION_MS };
  readonly savedSeries = this.withSaved ? buildSavedSeries(this.start) : undefined;
  private feed?: ReturnType<typeof setInterval>;
  private stats = emptyStats();

  constructor() {
    afterNextRender(() => {
      let sent = 0;
      this.feed = setInterval(() => {
        // Every topic's value each tick, as the graph page pushes a socket value into its topic's series
        for (const due = dueTicks(this.start, Date.now()); sent < due; sent++) {
          const now = Date.now();
          this.topics.forEach((topic, i) => topic.updates.next([[{ x: now, y: benchValue(i, now - this.start) }]]));
        }
      }, BENCH_PERIOD_MS);

      window.overlayBench = {
        zoom: (factor) => this.graph().zoomBy(zoomAmount(factor), this.start),
        pan: (ms) => this.graph().panBy(ms),
        reset: () => this.graph().resetZoom(),
        savedLayerStats: (reset = false) => {
          const { stats } = this;
          if (reset) this.stats = emptyStats();
          return stats;
        }
      };
      // Without a saved layer, ready once the first live points are drawn
      if (!this.withSaved) requestAnimationFrame(() => requestAnimationFrame(() => this.markReady()));
    });
  }

  onSavedLayerDrawn({ drawMs, scriptMs, lagsMs }: SavedLayerDrawn): void {
    this.stats.drawMs.push(drawMs);
    this.stats.scriptMs.push(scriptMs);
    this.stats.lagsMs.push(...lagsMs);
    this.markReady();
  }

  private markReady(): void {
    document.body.dataset['ready'] = '1';
  }

  ngOnDestroy(): void {
    clearInterval(this.feed);
    this.topics.forEach(({ updates }) => updates.complete());
    delete window.overlayBench;
    delete document.body.dataset['ready'];
  }
}
