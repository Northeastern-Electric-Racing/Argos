import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Chart } from 'chart.js';
import { ButtonComponent } from 'src/components/argos-button/argos-button.component';
import { listSavedGraphs, viewSavedLines } from 'src/api/saved-graph.api';
import CustomGraphComponent from 'src/pages/graph-page/graph/graph.component';
import { inMemoryLine, SavedLine, SavedView } from 'src/pages/graph-page/graph/saved-chart.utils';
import { SERIES_COLORS } from 'src/pages/graph-page/graph/graph-chart.utils';
import { createSavedOverlay } from 'src/pages/graph-page/saved-graphs/saved-overlay';
import { SavedGraph } from 'src/utils/saved-graph.utils';
import { GraphData, ObservableGraphInfo } from 'src/utils/types.utils';
import { toSavedSeries } from './saved-graphs-bench.utils';

/** What bench/saved-graphs-bench.mjs reads: when the saved chart was redrawn, and what it drew. */
type SavedGraphsBench = {
  /**
   * Each redraw since the page opened: when its drawing calls ended, when the frame with it had been painted, and
   * whether it had all the detail the plot can show, or was drawn from what was held while the rest was fetched.
   */
  draws: { drawnAt: number; paintedAt?: number; sharp: boolean; lines: number }[];
  /** The points the saved chart holds now, by graph and topic, at the times and values they were saved with. */
  points(): { graph: string; key: string; points: GraphData[] }[];
};

declare global {
  interface Window {
    savedGraphsBench?: SavedGraphsBench;
  }
}

/**
 * Dev-only benchmark page for #1140: the real graph with the first `?graphs=` graphs named "Bench ..." on scylla-server,
 * opened by a click. They are drawn from views the server thins; or, with `?json=<url>`, from #861's scylla-server at that
 * url, which sends each whole as JSON, held and thinned in the browser as #1099 does.
 */
@Component({
  selector: 'saved-graphs-bench',
  host: { class: 'block h-[calc(100vh-60px)] p-4' },
  imports: [ButtonComponent, CustomGraphComponent],
  templateUrl: './saved-graphs-bench.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export default class SavedGraphsBenchComponent {
  private params = inject(ActivatedRoute).snapshot.queryParamMap;
  protected readonly count = Number(this.params.get('graphs') ?? 1);
  private readonly jsonUrl = this.params.get('json');
  private overlay = createSavedOverlay({
    fetchView: viewSavedLines,
    onGone: ({ name }) => console.error(`${name} is gone`)
  });
  /** With `?json=`, the lines held whole. */
  private held = signal<{ lines: SavedLine[]; xWindow: { min: number; max: number } } | undefined>(undefined);
  private names = new Map<string, string>();
  private draws: SavedGraphsBench['draws'] = [];

  protected readonly noTopics: ObservableGraphInfo[] = [];
  protected readonly config = { maxPoints: 1000, yMin: null, yMax: null, rangeMode: 'time' as const, timeRangeMs: 30_000 };
  protected readonly lines = computed(() => this.held()?.lines ?? this.overlay.lines());
  protected readonly xWindow = computed(() => this.held()?.xWindow ?? this.overlay.xWindow());

  constructor() {
    window.savedGraphsBench = { draws: this.draws, points: () => this.points() };
    inject(DestroyRef).onDestroy(() => {
      this.overlay.destroy();
      delete window.savedGraphsBench;
    });
  }

  protected open = async (): Promise<void> => {
    const listed: { id: number; name: string }[] = await (
      this.jsonUrl ? fetch(`${this.jsonUrl}/graphs`) : listSavedGraphs()
    ).then((response) => response.json());
    const graphs = listed
      .filter(({ name }) => name.startsWith('Bench '))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, this.count);
    if (this.jsonUrl) await this.openWhole(graphs);
    else {
      for (const graph of graphs as SavedGraph[]) {
        graph.lines.forEach(({ id }) => this.names.set(String(id), graph.name));
        this.overlay.open(graph);
      }
    }
  };

  /** Fetches whole graphs one at a time, as parsing several at once would hold all their JSON together. */
  private async openWhole(graphs: { id: number; name: string }[]): Promise<void> {
    const lines: SavedLine[] = [];
    let xWindow: { min: number; max: number } | undefined;
    for (const [n, { id, name }] of graphs.entries()) {
      const series = toSavedSeries(await (await fetch(`${this.jsonUrl}/graphs/${id}`)).json());
      const start = Math.min(...series.map(({ times }) => times[0]));
      const end = Math.max(...series.map(({ times }) => times[times.length - 1]));
      xWindow ??= { min: start, max: end };
      xWindow = { min: xWindow.min, max: Math.max(xWindow.max, xWindow.min + end - start) };
      for (const each of series) {
        const lineId = `${name}/${each.key}`;
        this.names.set(lineId, name);
        const color = SERIES_COLORS[n % SERIES_COLORS.length];
        lines.push(inMemoryLine(each, { id: lineId, shiftMs: xWindow.min - start, color }));
      }
    }
    if (xWindow) this.held.set({ lines, xWindow });
  }

  protected drawn(): void {
    const draw: SavedGraphsBench['draws'][number] = {
      drawnAt: performance.now(),
      sharp: false,
      lines: this.lines().length
    };
    this.draws.push(draw);
    // What is missing is asked for right after the redraw (viewChanged)
    queueMicrotask(() => (draw.sharp = !this.overlay.loading()));
    requestAnimationFrame(() => setTimeout(() => (draw.paintedAt = performance.now())));
  }

  protected viewChanged(view: SavedView): void {
    if (!this.jsonUrl) this.overlay.look(view);
  }

  private points(): ReturnType<SavedGraphsBench['points']> {
    const canvas = document.querySelector<HTMLCanvasElement>('graph canvas[data-layer="saved"]');
    const datasets = (canvas && Chart.getChart(canvas)?.data.datasets) ?? [];
    return this.lines().map(({ id, key }, i) => ({
      graph: this.names.get(id) ?? '',
      key,
      points: (datasets[i]?.data ?? []) as GraphData[]
    }));
  }
}
