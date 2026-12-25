import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Chart } from 'chart.js';
import { BehaviorSubject } from 'rxjs';
import CustomGraphComponent from 'src/pages/graph-page/graph/graph.component';
import { SavedChartDraw, SavedSeries } from 'src/pages/graph-page/graph/saved-chart.utils';
import { writeGraphFile } from 'src/pages/graph-page/saved-graphs/graph-file.utils';
import { linesFromJson, SavedGraphJson } from 'src/pages/graph-page/saved-graphs/graph-snapshot.utils';
import { browserGraphStore, GRAPH_STORE, GraphStore } from 'src/pages/graph-page/saved-graphs/graph-store';
import { OpenGraphsBarComponent } from 'src/pages/graph-page/saved-graphs/open-graphs-bar/open-graphs-bar.component';
import { overlayLayers, overlayWindow } from 'src/pages/graph-page/saved-graphs/overlay.utils';
import { SavedGraphsService } from 'src/pages/graph-page/saved-graphs/saved-graphs.service';
import {
  BENCH_PERIOD_MS,
  BENCH_TOPICS,
  benchTopic,
  benchValue,
  dueTimes,
  SAVED_DURATION_MS
} from 'src/pages/overlay-bench/overlay-bench.utils';
import { GraphData, ObservableGraphInfo } from 'src/utils/types.utils';
import { benchRun, benchRunLine, benchRunName, benchRunStart, checkPoints, runAsJson } from './bench-runs.utils';

/** What bench/saved-graphs.mjs reads: it zooms and pans with the mouse, and asks here what came of it. */
type SavedGraphsBench = {
  /** Each graph's stored size, and how long opening it took. */
  stored: number[];
  openMs: number[];
  /** From starting to open the first graph to all of them being drawn, in the detail the view needs. */
  drawnMs: number;
  /** Every view is drawn from all the detail it needs. */
  settled(): boolean;
  /** When the saved lines were last redrawn (performance.now()), and how many of the samples in the view they drew. */
  lastDraw(): { at: number; draws: number; drawn: number; saved: number };
  /** Compares the points on screen, zoomed in, with the Runs that were saved. */
  check(): { compared: number; wrong: number };
  /** Reads all of a graph back, 20 s at a time as a zoomed-in graph would, and compares it with the Run saved. */
  checkAll(run: number): Promise<{ compared: number; wrong: number }>;
};

declare global {
  interface Window {
    savedGraphsBench?: SavedGraphsBench;
  }
}

/**
 * Dev-only page for trying and measuring saved graphs without a backend (#1138): ten live topics at 100 Hz over
 * `?graphs=N` (3 by default) synthetic Runs of 1.2M points each, saved in this browser the first time and opened
 * after. `&format=json` opens the same Runs from #861's JSON instead, loaded whole and drawn as #1099 draws one.
 */
@Component({
  selector: 'saved-graphs-bench',
  host: { class: 'flex h-[calc(100vh-60px)] flex-col p-4' },
  imports: [CustomGraphComponent, OpenGraphsBarComponent],
  templateUrl: './saved-graphs-bench.component.html',
  // Its own saved graphs, apart from the graph page's
  providers: [{ provide: GRAPH_STORE, useFactory: () => browserGraphStore('argos-bench-graphs') }, SavedGraphsService],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export default class SavedGraphsBenchComponent {
  private readonly params = inject(ActivatedRoute).snapshot.queryParamMap;
  private readonly count = Number(this.params.get('graphs') ?? 3);
  private readonly fromJson = this.params.get('format') === 'json';
  protected readonly graphs = inject(SavedGraphsService);
  private readonly files = inject(GRAPH_STORE);
  private readonly start = Date.now();
  private next = this.start;

  /** What it is doing before the graphs are open. */
  protected readonly status = signal('');
  protected readonly topics: ObservableGraphInfo[] = Array.from({ length: BENCH_TOPICS }, (_, i) => ({
    label: benchTopic(i),
    updates: new BehaviorSubject<GraphData[][]>([])
  }));
  protected readonly config = {
    maxPoints: 1000,
    yMin: null,
    yMax: null,
    rangeMode: 'time' as const,
    timeRangeMs: SAVED_DURATION_MS
  };
  protected readonly layers = computed(() => overlayLayers(this.graphs.open(), { at: this.start }));
  /** With `&format=json`, every graph's points, held whole. */
  protected readonly jsonSeries = signal<SavedSeries[]>([]);
  protected readonly xWindow = computed(() => {
    const ends = this.jsonSeries().map(({ times, shiftMs = 0 }) => times[times.length - 1] + shiftMs);
    const max = ends.length ? Math.max(...ends) : this.start + SAVED_DURATION_MS;
    return overlayWindow(this.graphs.open(), this.start) ?? { min: this.start, max };
  });
  protected readonly draw = signal<SavedChartDraw | undefined>(undefined);
  private lastDraw = { at: 0, draws: 0, drawn: 0, saved: 0 };

  constructor() {
    const timer = setInterval(() => this.feed(), BENCH_PERIOD_MS);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      delete window.savedGraphsBench;
      delete document.body.dataset['saved'];
      delete document.body.dataset['ready'];
    });
    void this.openAll();
  }

  protected savedChartDrawn(draw: SavedChartDraw): void {
    this.lastDraw = { at: performance.now(), draws: this.lastDraw.draws + 1, drawn: draw.drawn, saved: draw.saved };
    this.draw.set(draw);
  }

  private async openAll(): Promise<void> {
    const store = this.fromJson ? browserGraphStore('argos-bench-graphs-json') : this.files;
    const stored = await this.saveMissing(store);
    document.body.dataset['saved'] = '1';
    this.status.set('Opening the graphs');

    const startedAt = performance.now();
    const openMs: number[] = [];
    for (const { id } of stored) {
      const openedAt = performance.now();
      if (this.fromJson) await this.openJson(store, id);
      else await this.graphs.openGraph(id);
      openMs.push(performance.now() - openedAt);
    }
    this.status.set('');
    const drawnMs = (await this.drawnInFull()) - startedAt;

    window.savedGraphsBench = {
      stored: stored.map(({ bytes }) => bytes),
      openMs,
      drawnMs,
      settled: () => this.settled(),
      lastDraw: () => this.lastDraw,
      check: () => this.check(),
      checkAll: (run) => this.checkAll(run)
    };
    document.body.dataset['ready'] = '1';
  }

  /** Saves the Runs not saved yet, and lists the first `count`. */
  private async saveMissing(store: GraphStore) {
    const byName = new Map((await store.list()).map((graph) => [graph.name, graph]));
    for (let run = 0; run < this.count; run++) {
      const name = benchRunName(run);
      if (byName.has(name)) continue;
      this.status.set(`Saving ${name} of ${this.count}, 1.2M points`);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const lines = benchRun(run);
      performance.mark('save');
      const savedAt = benchRunStart(run) + SAVED_DURATION_MS;
      const file = this.fromJson
        ? new Blob([JSON.stringify(runAsJson(run, lines))])
        : await writeGraphFile({ name, savedAt, source: `Run #${run + 1}` }, lines);
      byName.set(name, await store.add({ name, savedAt, file }));
      performance.measure('saved', 'save');
    }
    return Array.from({ length: this.count }, (_, run) => byName.get(benchRunName(run))!);
  }

  /** Opens a graph the way #861's JSON has to be: read, parsed and held whole. */
  private async openJson(store: GraphStore, id: number): Promise<void> {
    const saved = JSON.parse(await (await store.file(id))!.text()) as SavedGraphJson;
    const lines = linesFromJson(saved.graph);
    const shiftMs = this.start - lines[0].times[0];
    this.jsonSeries.update((all) => [
      ...all,
      ...lines.map(({ topic, index, times, values }) => ({
        id: `${id}: ${topic} ${index}`,
        key: `${topic} ${index}`,
        times,
        values,
        shiftMs
      }))
    ]);
  }

  private settled(): boolean {
    return this.graphs.open().every(({ reader }) => !reader.loading());
  }

  /** The time at which every graph had been drawn in the detail the view needs. */
  private async drawnInFull(): Promise<number> {
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    // Two frames after the last load: its redraw is asked for in one and on screen by the next
    for (let quiet = 0; quiet < 2; ) {
      await frame();
      quiet = this.settled() && (this.lastDraw.draws > 0 || this.count === 0) ? quiet + 1 : 0;
    }
    return this.lastDraw.at;
  }

  private check(): { compared: number; wrong: number } {
    const chart = Chart.getChart(document.querySelector<HTMLCanvasElement>('graph canvas[data-layer="saved"]')!)!;
    const { min, max } = chart.scales['x'];
    const shown = chart.data.datasets.map(({ data }) => data as GraphData[]);
    return shown.reduce(
      (total, points, i) => {
        const run = Math.floor(i / BENCH_TOPICS);
        const shiftMs = this.start - benchRunStart(run);
        const { compared, wrong } = checkPoints(
          benchRunLine(run, i % BENCH_TOPICS),
          points.filter(({ x }) => x >= min && x <= max).map(({ x, y }) => ({ x: x - shiftMs, y })),
          { min: min - shiftMs, max: max - shiftMs }
        );
        return { compared: total.compared + compared, wrong: total.wrong + wrong };
      },
      { compared: 0, wrong: 0 }
    );
  }

  private async checkAll(run: number): Promise<{ compared: number; wrong: number }> {
    const { reader } = this.graphs.open()[run];
    const lines = benchRun(run);
    const total = { compared: 0, wrong: 0 };
    const spanMs = 20_000;
    for (let min = reader.header.start; min <= reader.header.end; min += spanMs) {
      const view = { min, max: min + spanMs - 0.5, width: 1300 };
      reader.lines(view);
      await reader.settled();
      reader.lines(view).forEach(({ times, values }, i) => {
        const points = Array.from(times, (x, k) => ({ x, y: values[k] })).filter(({ x }) => x >= view.min && x <= view.max);
        const { compared, wrong } = checkPoints(lines[i], points, view);
        total.compared += compared;
        total.wrong += wrong;
      });
    }
    return total;
  }

  private feed(): void {
    for (const t of dueTimes(this.next, Date.now())) {
      this.topics.forEach((topic, i) => topic.updates.next([[{ x: t, y: benchValue(i, t) }]]));
      this.next = t + BENCH_PERIOD_MS;
    }
  }
}
