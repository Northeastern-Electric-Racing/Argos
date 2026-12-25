import { computed, inject, Injectable, signal } from '@angular/core';
import { ToastService } from 'src/ui/toast/toast.service';
import { Extent, SavedChartDraw, SavedLineSource } from '../graph/saved-chart.utils';
import { createChunkReader } from './chunk-reader';
import { diskLine } from './disk-line';
import { colorSlot, graphColor, lineUpOffsets, OpenGraph, sharedWindow } from './open-graphs.utils';
import { createSavedGraphDb, StoredGraph } from './saved-graph-db';
import { GraphToSave, parseSavedGraphFile, savedGraphFileParts } from './saved-graph.utils';

/** Memory for chunks read from disk, the last ones drawn kept, so going back needs no read; more only if the view does. */
const SPARE_BYTES = 8e6;
/** The open graphs' ids, for this tab: a reload opens them again. */
const OPEN_KEY = 'argos-open-saved-graphs';
/** How long finer points may take to read before the page says so. */
const SLOW_READ_MS = 300;

/** The highlighted graph's lines, and the others' while one is. */
const HIGHLIGHTED = { width: 2, alpha: 'ff' };
const FADED = { alpha: '40' };

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * The graphs saved on this browser's disk, and the ones open on the graph page. An open graph's points stay on disk:
 * in memory are its outline and the chunks the view needs. Provided by the graph page, so leaving it frees them.
 */
@Injectable()
export class SavedGraphsService {
  private toast = inject(ToastService);
  private db = createSavedGraphDb();
  /** Counts finished reads, so the lines are drawn again with what came in. */
  private reads = signal(0);
  private reader = createChunkReader({
    read: this.db.read,
    budgetBytes: SPARE_BYTES,
    onRead: () => this.reads.update((n) => n + 1),
    onError: (error) => void this.onReadFailed(error)
  });
  private opening = new Set<number>();
  private slowTimer: ReturnType<typeof setTimeout> | undefined;

  /** Every graph saved, newest first. */
  readonly graphs = signal<StoredGraph[]>([]);
  readonly open = signal<OpenGraph[]>([]);
  /** Whether this browser won't store anything (such as with site data blocked). */
  readonly unavailable = signal(false);
  /** Whether finer points are taking a while to read, with the outline on screen meanwhile. */
  readonly readingSlowly = signal(false);

  /**
   * The time range of the other data on screen, whose start the open graphs line up with; for `live` data just where it
   * started. Under live data they always are: at their own times they would be long gone.
   */
  readonly onScreen = signal<(Extent & { live?: true }) | undefined>(undefined);
  /** Whether the open graphs are drawn starting together, rather than at the times they were recorded. */
  readonly liningUp = signal(true);
  /** Whether several open graphs get a color each, rather than their topics' colors. */
  readonly coloringByGraph = signal(true);
  readonly highlighted = signal<number | undefined>(undefined);
  /** The one topic to compare, or undefined for all of them. */
  readonly topic = signal<string | undefined>(undefined);
  /** The topics the open graphs have, in the order they were saved. */
  readonly topics = computed(() => [...new Set(this.open().flatMap(({ graph }) => graph.lines.map(({ topic }) => topic)))]);

  private offsets = computed(() => {
    const graphs = this.open().map(({ graph }) => graph);
    const onScreen = this.onScreen();
    return onScreen?.live || this.liningUp() ? lineUpOffsets(graphs, onScreen?.min) : graphs.map(() => 0);
  });

  /** The x window that shows every open graph and the other data on screen; undefined with none open. */
  readonly window = computed(() =>
    sharedWindow(
      this.open().map(({ graph }) => graph),
      this.offsets(),
      this.onScreen()
    )
  );

  /** The open graphs' lines, for the saved chart; the highlighted graph's last, so on top. */
  readonly lines = computed<SavedLineSource[]>(() => {
    this.reads();
    const highlighted = this.highlighted();
    const offsets = this.offsets();
    const chosen = this.topics().find((topic) => topic === this.topic());
    const lines = this.open().flatMap(({ graph, outlines }, i) =>
      graph.lines.flatMap((stored, line) =>
        chosen !== undefined && stored.topic !== chosen
          ? []
          : diskLine({
              graphId: graph.id,
              line,
              stored,
              outline: outlines[line],
              chunk: this.reader.chunk,
              offsetMs: offsets[i],
              look: {
                color: this.colorOf(graph.id),
                ...(highlighted === graph.id ? HIGHLIGHTED : highlighted === undefined ? {} : FADED)
              }
            })
      )
    );
    const isHighlighted = ({ id }: SavedLineSource) => id.startsWith(`${highlighted}/`);
    return [...lines.filter((line) => !isHighlighted(line)), ...lines.filter(isHighlighted)];
  });

  /** An open graph's own color, or undefined while lines take their topics' colors. */
  colorOf(id: number): string | undefined {
    const open = this.open();
    const graph = open.find((o) => o.graph.id === id);
    return graph && open.length > 1 && this.coloringByGraph() ? graphColor(graph.slot) : undefined;
  }

  toggleHighlight(id: number): void {
    this.highlighted.update((current) => (current === id ? undefined : id));
  }

  /** Lists the graphs on disk, and closes any open one that has gone (deleted in another tab, or cleared). */
  async refresh(): Promise<void> {
    try {
      const graphs = await this.db.list();
      this.graphs.set(graphs);
      this.unavailable.set(false);
      const ids = new Set(graphs.map(({ id }) => id));
      for (const { graph } of this.open().filter((o) => !ids.has(o.graph.id))) {
        this.closeGraph(graph.id);
        this.toast.add({
          severity: 'warn',
          summary: 'Saved Graph Closed',
          detail: `${graph.name} is no longer on this browser`
        });
      }
    } catch {
      this.unavailable.set(true);
    }
  }

  /** Lists the graphs on disk and opens the ones this tab had open before a reload. */
  async restore(): Promise<void> {
    await this.refresh();
    const ids: unknown = JSON.parse(sessionStorage.getItem(OPEN_KEY) ?? '[]');
    if (Array.isArray(ids)) await this.openGraphs(ids);
  }

  /** Saves a graph on this browser's disk; false, after telling the user why, if it couldn't. */
  async save(graph: GraphToSave): Promise<boolean> {
    try {
      await this.db.add(graph);
      this.toast.add({ severity: 'success', summary: 'Graph Saved', detail: graph.name });
      // Asks the browser not to clear it when disk space runs low; only https and localhost pages may
      void navigator.storage?.persist?.().catch(() => false);
    } catch (error) {
      const full = error instanceof DOMException && error.name === 'QuotaExceededError';
      const detail = full ? 'This browser has no room for it. Delete some saved graphs first.' : messageOf(error);
      this.toast.add({ severity: 'error', summary: 'Save Failed', detail });
      return false;
    }
    await this.refresh();
    return true;
  }

  /** Opens graphs together, so the page draws them once: only their outlines are read here. */
  async openGraphs(ids: readonly number[]): Promise<void> {
    const isOpen = (id: number) => this.opening.has(id) || this.open().some(({ graph }) => graph.id === id);
    const graphs = ids.flatMap((id) => this.graphs().find((graph) => graph.id === id && !isOpen(id)) ?? []);
    graphs.forEach(({ id }) => this.opening.add(id));
    const read = await Promise.allSettled(
      graphs.map(({ id, lines }) =>
        this.db.read(lines.map(({ levels }, line) => ({ graphId: id, line, level: levels.length - 1, from: 0, to: 0 })))
      )
    );
    const open = [...this.open()];
    graphs.forEach((graph, i) => {
      this.opening.delete(graph.id);
      const outlines = read[i];
      if (outlines.status === 'rejected') return;
      open.push({
        graph,
        outlines: outlines.value.map(([outline]) => outline),
        slot: colorSlot(open.map(({ slot }) => slot))
      });
    });
    if (graphs.length) this.setOpen(open);
    const failed = read.find((result) => result.status === 'rejected');
    if (!failed) return;
    this.toast.add({ severity: 'error', summary: 'Open Failed', detail: messageOf(failed.reason) });
    await this.refresh();
  }

  closeGraph(id: number): void {
    this.setOpen(this.open().filter(({ graph }) => graph.id !== id));
    this.reader.forget(id);
    if (this.highlighted() === id) this.highlighted.set(undefined);
  }

  async remove(id: number): Promise<void> {
    this.closeGraph(id);
    try {
      await this.db.remove(id);
    } catch (error) {
      this.toast.add({ severity: 'error', summary: 'Delete Failed', detail: messageOf(error) });
    }
    await this.refresh();
  }

  /** A saved graph as #861's file; undefined, after telling the user why, if it couldn't be read. */
  async toFile(graph: StoredGraph): Promise<Blob | undefined> {
    try {
      return new Blob(savedGraphFileParts({ ...graph, lines: await this.db.readLines(graph) }), {
        type: 'application/json'
      });
    } catch (error) {
      this.toast.add({ severity: 'error', summary: 'Export Failed', detail: messageOf(error) });
      await this.refresh();
      return undefined;
    }
  }

  /** Saves a graph from one of #861's files. */
  async saveFile(file: Blob): Promise<boolean> {
    const graph = parseSavedGraphFile(await file.text());
    if (graph) return this.save(graph);
    this.toast.add({ severity: 'error', summary: 'Invalid File', detail: 'Not an exported saved graph' });
    return false;
  }

  /** Follows the saved chart's redraws, to say so when finer points take long to read. */
  onDrawn({ complete }: SavedChartDraw): void {
    clearTimeout(this.slowTimer);
    if (complete) this.readingSlowly.set(false);
    else this.slowTimer = setTimeout(() => this.readingSlowly.set(this.open().length > 0), SLOW_READ_MS);
  }

  /** How much memory the open graphs' points take: their outlines, and the chunks read for the view. */
  heldBytes(): number {
    const outlines = this.open().flatMap((open) => open.outlines);
    return outlines.reduce((sum, { times }) => sum + 2 * times.byteLength, this.reader.bytes());
  }

  private setOpen(open: OpenGraph[]): void {
    this.open.set(open);
    sessionStorage.setItem(OPEN_KEY, JSON.stringify(open.map(({ graph }) => graph.id)));
  }

  private async onReadFailed(error: unknown): Promise<void> {
    const before = this.open().length;
    await this.refresh();
    // Closing the graph that has gone says enough
    if (this.open().length === before) {
      this.toast.add({ severity: 'error', summary: 'Saved Graph Unreadable', detail: messageOf(error) });
    }
  }
}
