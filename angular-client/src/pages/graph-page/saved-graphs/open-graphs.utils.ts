import { MIN_X_RANGE_MS, SERIES_COLORS } from '../graph/graph-chart.utils';
import { Extent } from '../graph/saved-chart.utils';
import { Points } from './graph-levels.utils';
import { StoredGraph } from './saved-graph-db';

/** A graph open on the page: its outline (each line's coarsest level) is all that is always in memory. */
export type OpenGraph = { graph: StoredGraph; outlines: Points[]; slot: number };

type Span = Pick<StoredGraph, 'startMs' | 'endMs'>;

/** How much later (ms) than recorded to draw each graph, so that they all start at `startMs` (or with the first one). */
export const lineUpOffsets = (graphs: readonly Span[], startMs = graphs[0]?.startMs): number[] =>
  graphs.map((graph) => startMs - graph.startMs);

/** The x window that shows every open graph whole, where its offset puts it, and the other data on screen. */
export const sharedWindow = (graphs: readonly Span[], offsets: readonly number[], onScreen?: Extent): Extent | undefined => {
  if (!graphs.length) return undefined;
  const min = Math.min(onScreen?.min ?? Infinity, ...graphs.map(({ startMs }, i) => startMs + offsets[i]));
  const max = Math.max(onScreen?.max ?? -Infinity, ...graphs.map(({ endMs }, i) => endMs + offsets[i]));
  return { min, max: Math.max(max, min + MIN_X_RANGE_MS) };
};

/** The palette in another order: live topics take their colors from its start, so graphs start with the later ones. */
const GRAPH_COLORS = [8, 5, 7, 6, 4, 9, 0, 1, 2, 3].map((i) => SERIES_COLORS[i]);

export const graphColor = (slot: number): string => GRAPH_COLORS[slot % GRAPH_COLORS.length];

/** The first color slot none of the open graphs has. */
export const colorSlot = (taken: readonly number[]): number => {
  let slot = 0;
  while (taken.includes(slot)) slot++;
  return slot;
};
