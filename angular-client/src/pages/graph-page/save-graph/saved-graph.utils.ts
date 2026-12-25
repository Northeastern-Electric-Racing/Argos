import type { Signal } from '@angular/core';
import { BehaviorSubject } from 'rxjs';
import type { GraphData, ObservableGraphInfo } from 'src/utils/types.utils';

/** One line of a saved graph: one of a topic's values over time. */
export interface SavedSeries {
  topic: string;
  /** Which of the topic's values the line shows: a topic can carry several, e.g. an accelerometer's x, y and z. */
  index: number;
  points: GraphData[];
}

/** A graph's data at full resolution and the view it was drawn in: what every way of saving saves, and opens again. */
export interface SavedGraph {
  /** What the graph showed, e.g. "Run #12": kept as text, since run ids restart after a database wipe. */
  source: string;
  multipleYAxes: boolean;
  yMin: number | null;
  yMax: number | null;
  /** The graph's lines in legend order. */
  series: SavedSeries[];
}

/** The graph on screen, as the ways of saving read it: when one is used, not when the dialog opens, as it may be live. */
export interface GraphSource {
  hasData: Signal<boolean>;
  toSavedGraph: () => SavedGraph;
  /** The chart as a PNG, or undefined when there is none. */
  toImage: () => Promise<Blob | undefined>;
}

/** The series as the graph takes them: one entry per topic, its values at their index (unsaved ones left out). */
export function toGraphInfo(series: readonly SavedSeries[]): ObservableGraphInfo[] {
  const topics = new Map<string, GraphData[][]>();
  for (const { topic, index, points } of series) {
    const values = topics.get(topic) ?? [];
    values[index] = points;
    topics.set(topic, values);
  }
  return Array.from(topics, ([label, values]) => ({ label, updates: new BehaviorSubject(values) }));
}

/** A name for a file saved from the graph: argos-graph-<time>.<extension>. */
export function graphFileName(extension: string): string {
  // Joined rather than a template literal: tw-lint reads "graph-${" as a built h-* class
  const time = new Date().toISOString().replace(/[:.]/g, '-');
  return 'argos-graph-' + time + '.' + extension;
}
