import { afterNextRender, ChangeDetectionStrategy, Component, DestroyRef, effect, inject, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { BehaviorSubject } from 'rxjs';
import Storage from 'src/services/storage.service';
import { GraphData, ObservableGraphInfo } from 'src/utils/types.utils';
import CustomGraphComponent from '../graph-page/graph/graph.component';
import {
  BENCH_TOPICS,
  benchValue,
  buildSavedGraph,
  pluginZoomAmount,
  SAMPLE_PERIOD_MS,
  SAVED_DURATION_MS,
  samplesDue
} from './overlay-bench.utils';

/** What bench/overlay-bench.mjs drives: the graph's own zoom and pan, as a user's wheel and drag do. */
type OverlayBench = { zoom(factor: number): void; pan(ms: number): void; reset(): void };

declare global {
  interface Window {
    overlayBench?: OverlayBench;
  }
}

/**
 * Dev-only benchmark page (/overlay-bench, not in the nav) for the graph-overlay spikes (#842): the graph in live mode,
 * fed ten topics at 100 Hz through Storage as the socket feeds real ones, with `?saved=1` adding a 20-minute saved
 * graph of the same topics that starts as live plotting does. The x-axis holds the saved graph's span.
 */
@Component({
  selector: 'overlay-bench',
  templateUrl: './overlay-bench.component.html',
  // 60px is the app nav bar
  host: { class: 'block h-[calc(100vh-60px)]' },
  imports: [CustomGraphComponent],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export default class OverlayBenchComponent {
  private storage = inject(Storage);
  private graph = viewChild(CustomGraphComponent);

  /** When live plotting starts: the saved graph's first point, and the live feed's first sample. */
  private readonly startMs = Date.now();
  readonly savedSeries: ReadonlyMap<string, GraphData[]> =
    inject(ActivatedRoute).snapshot.queryParamMap.get('saved') === '1' ? buildSavedGraph(this.startMs) : new Map();
  readonly xWindow = { min: this.startMs, max: this.startMs + SAVED_DURATION_MS };
  // A time range as long as the saved graph, so no live point is trimmed off before it ends
  readonly graphConfig = {
    maxPoints: 1000,
    yMin: null,
    yMax: null,
    rangeMode: 'time' as const,
    timeRangeMs: SAVED_DURATION_MS
  };

  /** Each topic's series, built from its Storage stream as the graph page builds them for live topics. */
  readonly topics: ObservableGraphInfo[] = BENCH_TOPICS.map((label) => {
    const target = { label, updates: new BehaviorSubject<GraphData[][]>([]) };
    this.storage
      .get(label)
      .pipe(takeUntilDestroyed())
      .subscribe((value) => target.updates.next(value.values.map((val) => [{ x: +value.time, y: +val }])));
    return target;
  });

  constructor() {
    const destroyRef = inject(DestroyRef);
    // Once the graph has subscribed to the series; samples due before then are caught up on the first tick
    afterNextRender(() => {
      let sent = 0;
      const feed = setInterval(() => {
        for (let due = samplesDue(this.startMs, sent, Date.now()); due > 0; due--, sent++) {
          const t = sent * SAMPLE_PERIOD_MS;
          const time = String(this.startMs + t);
          BENCH_TOPICS.forEach((topic, i) =>
            this.storage.addValue(topic, { values: [String(benchValue(i, t))], time, unit: '' })
          );
        }
      }, SAMPLE_PERIOD_MS);
      destroyRef.onDestroy(() => clearInterval(feed));
    });

    window.overlayBench = {
      // About the saved graph's start, where the live lines grow, so they stay in view when zoomed
      zoom: (factor) => this.graph()?.zoomBy(pluginZoomAmount(factor), this.startMs),
      pan: (ms) => this.graph()?.panBy(ms),
      reset: () => this.graph()?.resetZoom()
    };
    // The graph has drawn once it has data (the saved layer counts); ready after that frame
    effect(() => {
      if (this.graph()?.hasData()) requestAnimationFrame(() => (document.body.dataset['ready'] = '1'));
    });
    destroyRef.onDestroy(() => {
      delete window.overlayBench;
      delete document.body.dataset['ready'];
    });
  }
}
