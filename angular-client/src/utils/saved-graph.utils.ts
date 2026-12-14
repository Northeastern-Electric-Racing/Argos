import { BehaviorSubject } from 'rxjs';
import { DataType, GraphData, ObservableGraphInfo } from './types.utils';

/**
 * A graph as saved through scylla-server: its data, not a Run id, since Run ids restart after a database wipe. Each
 * topic's lines are its values' `[time ms, value]` pairs, one line per value of a multi-value DataType.
 */
export interface SavedGraphFormat {
  version: 1;
  /** What was graphed, as the page's header named it (e.g. "Run #3") */
  source: string;
  series: { topic: string; unit: string; lines: [number, number][][] }[];
}

/** A saved graph as listed by scylla-server */
export interface SavedGraphSummary {
  id: number;
  name: string;
  savedAt: number;
}

/** A saved graph as loaded; also the export file, which uploads back as a new saved graph */
export interface SavedGraph extends SavedGraphSummary {
  graph: SavedGraphFormat;
}

/** Snapshots the topics shown on the graph, leaving out any with nothing shown */
export const snapshotGraph = (source: string, dataTypes: DataType[], shown: ObservableGraphInfo[]): SavedGraphFormat => ({
  version: 1,
  source,
  series: shown
    .filter(({ updates }) => updates.value.some((line) => line.length > 0))
    .map(({ label, updates }) => ({
      topic: label,
      unit: dataTypes.find((dt) => dt.name === label)?.unit ?? '',
      lines: updates.value.map((line) => line.map(({ x, y }): [number, number] => [x, y]))
    }))
});

/** The graph's values for a saved graph, as the graph page holds them */
export const toGraphValues = (graph: SavedGraphFormat): ObservableGraphInfo[] =>
  graph.series.map(({ topic, lines }) => ({
    label: topic,
    updates: new BehaviorSubject<GraphData[][]>(lines.map((line) => line.map(([x, y]) => ({ x, y }))))
  }));

const isSavedGraphFormat = (graph: unknown): graph is SavedGraphFormat => {
  if (typeof graph !== 'object' || graph === null) return false;
  const { version, source, series } = graph as Record<string, unknown>;
  return (
    version === 1 &&
    typeof source === 'string' &&
    Array.isArray(series) &&
    series.every(
      (s) =>
        typeof s?.topic === 'string' &&
        typeof s?.unit === 'string' &&
        Array.isArray(s?.lines) &&
        s.lines.every((line: unknown) => Array.isArray(line))
    )
  );
};

/** Reads an exported saved-graph file as a graph to save, or null if it is not one */
export const parseSavedGraphFile = (text: string): { name: string; graph: SavedGraphFormat } | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const { name, graph } = parsed as Record<string, unknown>;
  return typeof name === 'string' && isSavedGraphFormat(graph) ? { name, graph } : null;
};
