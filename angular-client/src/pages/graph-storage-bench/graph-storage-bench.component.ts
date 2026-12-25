import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Chart, Plugin } from 'chart.js';
import { ButtonComponent } from 'src/components/argos-button/argos-button.component';
import { GraphData } from 'src/utils/types.utils';
import CustomGraphComponent from '../graph-page/graph/graph.component';
import { Extent, inMemory, SavedChartDraw, SavedLineSource, SavedSeries } from '../graph-page/graph/saved-chart.utils';
import { savedGraphFileParts } from '../graph-page/saved-graphs/saved-graph.utils';
import { SavedGraphsService } from '../graph-page/saved-graphs/saved-graphs.service';
import { benchGraph, countWrongPoints, fromJson } from './graph-storage-bench.utils';

/** One gesture and the redraws it caused, in ms from the input event to each being on screen. */
type Delay = { input: string; spanMs: number; firstMs?: number; completeMs?: number; drawMs: number[] };

/** What bench/graph-storage-bench.mjs drives; gestures themselves are real mouse and keyboard input. */
type GraphStorageBench = {
  /**
   * Keeps graphs 1 to n on this browser's disk, as #861's JSON for ?store=json, then as #1139 saves them for ?store=disk;
   * with what each took of the browser's storage, by its own estimate (only https and localhost pages get one).
   */
  seed(n: number): Promise<{ jsonBytes: number; jsonUsage: number; diskUsage: number; saveMs: number[] }>;
  /** The delays noted since the last call. */
  delays(): Delay[];
  /** Whether nothing is being read or drawn: the last gesture's redraw is complete and on screen. */
  settled(): boolean;
  /** Bytes the open graphs' points take in memory. */
  heldBytes(): number;
  /** Compares what the next redraw draws, point by point, with graphs 1 to n as they were made. */
  watchNextDraw(): void;
  checkDrawn(): { lines: number; points: number; wrong: number; spanMs: number };
  /** Reads graph n back from disk, whole, as #861's JSON; whether that is, byte for byte, the JSON it was saved with. */
  checkStored(n: number): Promise<boolean>;
};

declare global {
  interface Window {
    graphStorageBench?: GraphStorageBench;
  }
}

const JSON_DB = 'graph-storage-bench';
const promised = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

/** #861's JSON for each graph, as files on disk, so opening one is timed without the server or network it also needs. */
async function jsonFiles(mode: IDBTransactionMode): Promise<IDBObjectStore> {
  const request = indexedDB.open(JSON_DB, 1);
  request.onupgradeneeded = () => request.result.createObjectStore('files');
  return (await promised(request)).transaction('files', mode).objectStore('files');
}

/**
 * Dev-only benchmark page for the graph-storage spikes: the real graph with `?graphs=` saved graphs of 1.2M points open,
 * from this browser's disk as #1139 keeps them (`?store=disk`), or read from #861's JSON into memory (`?store=json`).
 */
@Component({
  selector: 'graph-storage-bench',
  host: { class: 'flex h-[calc(100vh-60px)] flex-col p-4' },
  imports: [ButtonComponent, CustomGraphComponent],
  providers: [SavedGraphsService],
  templateUrl: './graph-storage-bench.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export default class GraphStorageBenchComponent {
  private saved = inject(SavedGraphsService);
  private query = inject(ActivatedRoute).snapshot.queryParamMap;
  readonly store = this.query.get('store') === 'json' ? 'json' : 'disk';
  readonly count = Number(this.query.get('graphs') ?? 1);
  readonly config = { maxPoints: 1_000, yMin: null, yMax: null, rangeMode: 'time' as const, timeRangeMs: 30_000 };

  readonly ready = signal(false);
  readonly status = signal('');
  private jsonGraphs = signal<SavedSeries[][]>([]);
  private jsonLines = computed<SavedLineSource[]>(() =>
    this.jsonGraphs().flatMap((series, graph) => series.map((line) => ({ ...inMemory(line), id: `${graph}/${line.key}` })))
  );
  readonly lines = computed(() => (this.store === 'disk' ? this.saved.lines() : this.jsonLines()));
  readonly window = computed<Extent | undefined>(() => {
    if (this.store === 'disk') return this.saved.window();
    const [first] = this.jsonGraphs();
    return first && { min: first[0].times[0], max: first[0].times.at(-1)! };
  });

  private delays: Delay[] = [];
  private pending: { delay: Delay; at: number } | undefined;
  private isWatching = false;
  private drawn: { points: GraphData[][]; view: Extent } | undefined;

  constructor() {
    const watch: Plugin = {
      id: 'graphStorageBench',
      beforeDatasetsDraw: (chart) => {
        if (!this.isWatching || chart.canvas.dataset['layer'] !== 'saved') return;
        const { min, max } = chart.scales['x'];
        this.drawn = { points: chart.data.datasets.map(({ data }) => [...(data as GraphData[])]), view: { min, max } };
      }
    };
    Chart.register(watch);

    const note = (event: Event) => {
      if (event.type === 'wheel' && !(event as WheelEvent).ctrlKey) return;
      this.pending = { delay: { input: event.type, spanMs: 0, drawMs: [] }, at: event.timeStamp };
    };
    const inputs = ['mouseup', 'dblclick', 'wheel'];
    inputs.forEach((type) => window.addEventListener(type, note, { capture: true, passive: true }));

    window.graphStorageBench = {
      seed: (n) => this.seed(n),
      delays: () => this.delays.splice(0),
      settled: () => !this.pending,
      heldBytes: () =>
        this.store === 'disk'
          ? this.saved.heldBytes()
          : this.jsonGraphs()
              .flat()
              .reduce((sum, { times }) => sum + 2 * times.byteLength, 0),
      watchNextDraw: () => {
        this.isWatching = true;
        this.drawn = undefined;
      },
      checkDrawn: () => this.checkDrawn(),
      checkStored: async (n) => {
        const { name, lines, source } = benchGraph(n);
        const graph = this.saved.graphs().find((g) => g.name === name)!;
        const file = await this.saved.toFile(graph);
        const original = savedGraphFileParts({ id: graph.id, savedAt: graph.savedAt, name, source, lines }).join('');
        return (await file!.text()) === original;
      }
    };
    inject(DestroyRef).onDestroy(() => {
      Chart.unregister(watch);
      inputs.forEach((type) => window.removeEventListener(type, note, { capture: true }));
      delete window.graphStorageBench;
      delete document.body.dataset['ready'];
    });
    void this.saved.refresh().then(() => {
      this.ready.set(true);
      document.body.dataset['ready'] = '1';
    });
  }

  openAll = (event?: Event) => {
    // The click's own mouseup has just been noted; opening is timed from it
    if (event && this.pending) this.pending.delay.input = 'open';
    void (this.store === 'disk' ? this.openFromDisk() : this.openFromJson());
  };

  onDrawn({ totalMs, complete }: SavedChartDraw): void {
    const { pending } = this;
    if (!pending) return;
    const { delay, at } = pending;
    delay.drawMs.push(totalMs);
    // On screen once the frame this redraw is in has been painted: the task after the next animation frame
    requestAnimationFrame(() => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        const ms = performance.now() - at;
        delay.firstMs ??= ms;
        if (!complete || this.pending !== pending) return;
        delay.completeMs = ms;
        const { min, max } = this.liveChart().scales['x'];
        delay.spanMs = max - min;
        this.delays.push(delay);
        this.pending = undefined;
        this.status.set(`${delay.input}: ${Math.round(ms)} ms`);
      };
      channel.port2.postMessage(null);
    });
  }

  private liveChart(): Chart {
    return Chart.getChart(document.querySelector<HTMLCanvasElement>('graph canvas:not([data-layer])')!)!;
  }

  private async openFromDisk(): Promise<void> {
    const names = Array.from({ length: this.count }, (_, i) => benchName(i + 1));
    const ids = names.map((name) => this.saved.graphs().find((graph) => graph.name === name)!.id);
    await this.saved.openGraphs(ids);
  }

  private async openFromJson(): Promise<void> {
    const files = await jsonFiles('readonly');
    const blobs = await Promise.all(Array.from({ length: this.count }, (_, i) => promised<Blob>(files.get(i + 1))));
    const graphs: SavedSeries[][] = [];
    for (const blob of blobs) graphs.push(fromJson(await blob.text()));
    // Lined up as the disk's are, in place: a copy of the times would count against the JSON's memory
    const [[{ times: first }]] = graphs;
    for (const series of graphs) {
      const shift = first[0] - series[0].times[0];
      if (shift) series.forEach(({ times }) => times.forEach((t, i) => (times[i] = t + shift)));
    }
    this.jsonGraphs.set(graphs);
  }

  private async seed(n: number) {
    const usage = async () => (await navigator.storage.estimate()).usage ?? 0;
    const numbers = Array.from({ length: n }, (_, i) => i + 1);
    const empty = await usage();
    let jsonBytes = 0;
    for (const i of numbers) {
      const json = new Blob(savedGraphFileParts({ id: i, savedAt: 0, ...benchGraph(i) }));
      jsonBytes += json.size;
      await promised((await jsonFiles('readwrite')).put(json, i));
    }
    const withJson = await usage();
    const saveMs: number[] = [];
    for (const i of numbers) {
      const graph = benchGraph(i);
      const start = performance.now();
      await this.saved.save(graph);
      saveMs.push(performance.now() - start);
    }
    return { jsonBytes, jsonUsage: withJson - empty, diskUsage: (await usage()) - withJson, saveMs };
  }

  /** For ?store=disk: lines come graph by graph, each drawn as much later as its graph starts before the first. */
  private checkDrawn() {
    const { points, view } = this.drawn!;
    this.isWatching = false;
    this.drawn = undefined;
    const starts = this.saved.open().map(({ graph }) => graph.startMs);
    const wrong = starts.map((startMs, g) => {
      const { lines } = benchGraph(g + 1);
      const shift = starts[0] - startMs;
      const recorded = { min: view.min - shift, max: view.max - shift };
      return lines.map((line, i) => {
        const drawn = points[g * lines.length + i].map(({ x, y }) => ({ x: x - shift, y }));
        return countWrongPoints(drawn, line.points, recorded);
      });
    });
    return {
      lines: points.length,
      points: points.reduce((sum, drawn) => sum + drawn.length, 0),
      wrong: wrong.flat().reduce((sum, n) => sum + n, 0),
      spanMs: view.max - view.min
    };
  }
}

const benchName = (n: number) => `Run ${100 + n}`;
