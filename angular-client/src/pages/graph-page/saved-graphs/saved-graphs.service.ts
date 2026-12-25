import { inject, Injectable, signal } from '@angular/core';
import { SERIES_COLORS } from '../graph/graph-chart.utils';
import { writeGraphFile } from './graph-file.utils';
import { blobSource, GraphReader, openGraphFile } from './graph-reader';
import { GraphSnapshot, parseGraphJson } from './graph-snapshot.utils';
import { GRAPH_STORE, SavedGraphSummary } from './graph-store';

/** A saved graph drawn on the graph: `color` tells it apart when several are, and hiding it keeps its place. */
export type OpenGraph = { id: number; name: string; color: string; hidden: boolean; reader: GraphReader };

/** Line colors for open graphs, from the end of the live lines' palette, so the first few of each never match. */
const GRAPH_COLORS = [7, 6, 8, 5, 4, 2, 1, 3, 9, 0].map((i) => SERIES_COLORS[i]);

/** Lets the page draw between the lines of a long save. */
const nextTask = () => new Promise((resolve) => setTimeout(resolve));

/** The graphs saved in this browser, and those open on the graph page, which stay open as the user moves around. */
@Injectable({ providedIn: 'root' })
export class SavedGraphsService {
  private store = inject(GRAPH_STORE);
  private readonly savedGraphs = signal<readonly SavedGraphSummary[]>([]);
  private readonly openGraphs = signal<readonly OpenGraph[]>([]);
  /** Every saved graph, newest first, as of the last refresh, save or delete. */
  readonly saved = this.savedGraphs.asReadonly();
  /** The graphs open, in the order they were opened. */
  readonly open = this.openGraphs.asReadonly();
  private readonly opening = new Map<number, Promise<OpenGraph>>();

  async refresh(): Promise<void> {
    this.savedGraphs.set(await this.store.list());
  }

  /** Saves a graph with its thinned copies. */
  async save(name: string, { source, lines }: GraphSnapshot): Promise<SavedGraphSummary> {
    const savedAt = Date.now();
    const file = await writeGraphFile({ name, savedAt, source }, lines, nextTask);
    return this.add(name, savedAt, file);
  }

  /** Saves a graph from an exported file (or #861's exported JSON); null if it isn't one. */
  async importFile(file: Blob): Promise<SavedGraphSummary | null> {
    const reader = await openGraphFile(blobSource(file)).catch(() => null);
    // A file cut short can still have its header
    if (reader) return file.size === reader.bytes ? this.add(reader.header.name, reader.header.savedAt, file) : null;
    const parsed = parseGraphJson(await file.text());
    return parsed && this.save(parsed.name, parsed);
  }

  /** A saved graph's file, to export. */
  async file(id: number): Promise<Blob> {
    const file = await this.store.file(id);
    if (!file) throw new Error('This graph was deleted');
    return file;
  }

  /** Opens a saved graph over the others, reading only its header and coarsest copy. */
  openGraph(id: number): Promise<OpenGraph> {
    const already = this.open().find((graph) => graph.id === id);
    if (already) return Promise.resolve(already);
    // A second click while it opens waits for the same one
    let opening = this.opening.get(id);
    if (!opening) {
      opening = this.read(id).finally(() => this.opening.delete(id));
      this.opening.set(id, opening);
    }
    return opening;
  }

  closeGraph(id: number): void {
    this.openGraphs.update((open) => open.filter((graph) => graph.id !== id));
  }

  closeAll(): void {
    this.openGraphs.set([]);
  }

  toggleHidden(id: number): void {
    this.openGraphs.update((open) => open.map((graph) => (graph.id === id ? { ...graph, hidden: !graph.hidden } : graph)));
  }

  async delete(id: number): Promise<void> {
    await this.store.delete(id);
    this.closeGraph(id);
    await this.refresh();
  }

  private async read(id: number): Promise<OpenGraph> {
    const reader = await openGraphFile(blobSource(await this.file(id)));
    const used = new Set(this.open().map(({ color }) => color));
    const color = GRAPH_COLORS.find((c) => !used.has(c)) ?? GRAPH_COLORS[this.open().length % GRAPH_COLORS.length];
    const graph = { id, name: reader.header.name, color, hidden: false, reader };
    this.openGraphs.update((open) => [...open, graph]);
    return graph;
  }

  private async add(name: string, savedAt: number, file: Blob): Promise<SavedGraphSummary> {
    const saved = await this.store.add({ name, savedAt, file });
    await this.refresh();
    return saved;
  }
}
