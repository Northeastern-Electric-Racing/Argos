import { DataType, ObservableGraphInfo } from 'src/utils/types.utils';
import { GraphLine } from './graph-file.utils';

/** What Save keeps of the graph on screen: what it showed (e.g. "Run #3") and every line's points. */
export type GraphSnapshot = { source: string; lines: GraphLine[] };

/** Snapshots the topics shown on the graph, one line per value of each, leaving out any with nothing shown. */
export const snapshotGraph = (source: string, dataTypes: DataType[], shown: ObservableGraphInfo[]): GraphSnapshot => ({
  source,
  lines: shown.flatMap(({ label: topic, updates }) => {
    const unit = dataTypes.find((dt) => dt.name === topic)?.unit ?? '';
    return updates.value
      .map((points, index) => ({
        topic,
        unit,
        index,
        times: Float64Array.from(points, ({ x }) => x),
        values: Float64Array.from(points, ({ y }) => y)
      }))
      .filter(({ times }) => times.length > 0);
  })
});

/**
 * The JSON that #861's branch saves and exports: each topic's lines as `[time ms, value]` pairs. Read here so its
 * exports open, and as what the benchmark compares with.
 */
export type SavedGraphJson = {
  name: string;
  savedAt: number;
  graph: {
    version: 1;
    source: string;
    series: { topic: string; unit: string; lines: [number, number][][] }[];
  };
};

const isGraphJson = (graph: unknown): graph is SavedGraphJson['graph'] => {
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
        s.lines.every((line: unknown) => Array.isArray(line) && line.every((point) => Array.isArray(point)))
    )
  );
};

/** The lines of a graph saved as #861's JSON. */
export const linesFromJson = ({ series }: SavedGraphJson['graph']): GraphLine[] =>
  series.flatMap(({ topic, unit, lines }) =>
    lines.map((points, index) => ({
      topic,
      unit,
      index,
      times: Float64Array.from(points, ([time]) => time),
      values: Float64Array.from(points, ([, value]) => value)
    }))
  );

/** Reads a graph that #861's branch exported, or null if the text isn't one. */
export const parseGraphJson = (text: string): (GraphSnapshot & { name: string }) | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const { name, graph } = parsed as Record<string, unknown>;
  if (typeof name !== 'string' || !isGraphJson(graph)) return null;
  return { name, source: graph.source, lines: linesFromJson(graph) };
};
