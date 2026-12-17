import { afterNextRender, ChangeDetectionStrategy, Component, DestroyRef, inject, viewChild } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import CustomGraphComponent from 'src/pages/graph-page/graph/graph.component';
import { GraphData, ObservableGraphInfo } from 'src/utils/types.utils';
import {
  BENCH_PERIOD_MS,
  BENCH_TOPICS,
  benchTopic,
  benchValue,
  buildSavedGraph,
  dueTimes,
  SAVED_DURATION_MS
} from './overlay-bench.utils';

/** The harness bench/overlay-bench.mjs drives: zoom and pan through the live chart's zoom plugin. */
type OverlayBench = {
  /** Zooms in about the saved graph's start to 1/factor of the time shown. */
  zoom(factor: number): void;
  pan(ms: number): void;
  reset(): void;
  /** How long each saved-layer redraw took (ms), to show it redraws on view changes only. */
  layerDraws: number[];
};

declare global {
  interface Window {
    overlayBench?: OverlayBench;
  }
}

/**
 * Dev-only benchmark page for the graph-overlay spikes (#1090-#1093): the real graph in live mode, fed 10 synthetic
 * topics at 100 Hz through the per-topic series the graph page builds, over a 20-minute saved graph (`?saved=1`).
 */
@Component({
  selector: 'overlay-bench',
  host: { class: 'block h-[calc(100vh-60px)] p-4' },
  imports: [CustomGraphComponent],
  template: `
    <graph
      class="size-full"
      [realTime]="true"
      [valuesSubject]="topics"
      [graphConfig]="config"
      [xWindow]="xWindow"
      [savedGraph]="savedGraph"
      (savedLayerDrawn)="layerDrawn($event)"
    />
  `,
  changeDetection: ChangeDetectionStrategy.OnPush
})
export default class OverlayBenchComponent {
  private graph = viewChild.required(CustomGraphComponent);
  private readonly start = Date.now();
  private next = this.start;
  private readonly layerDraws: number[] = [];

  readonly topics: ObservableGraphInfo[] = Array.from({ length: BENCH_TOPICS }, (_, i) => ({
    label: benchTopic(i),
    updates: new BehaviorSubject<GraphData[][]>([])
  }));
  readonly savedGraph =
    inject(ActivatedRoute).snapshot.queryParamMap.get('saved') === '1' ? buildSavedGraph(this.start) : [];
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
      layerDraws: this.layerDraws
    };
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      delete window.overlayBench;
      delete document.body.dataset['ready'];
    });
    if (!this.savedGraph.length) afterNextRender(() => requestAnimationFrame(() => this.ready()));
  }

  layerDrawn(ms: number): void {
    this.layerDraws.push(ms);
    this.ready();
  }

  private ready(): void {
    document.body.dataset['ready'] = '1';
  }

  private feed(): void {
    for (const t of dueTimes(this.next, Date.now())) {
      this.topics.forEach((topic, i) => topic.updates.next([[{ x: t, y: benchValue(i, t) }]]));
      this.next = t + BENCH_PERIOD_MS;
    }
  }
}
