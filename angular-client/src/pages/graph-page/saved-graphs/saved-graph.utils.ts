import { DataType, GraphData, ObservableGraphInfo } from 'src/utils/types.utils';
import { Points, toPoints } from './graph-levels.utils';

/** One line of a graph: one value of a topic, with all its points. */
export type GraphLine = { topic: string; unit: string; index: number; points: Points };

/** A graph's data, not its Run's id, since Run ids restart after a database wipe (#861). */
export type GraphToSave = {
  name: string;
  /** What was graphed, as the page's header named it (e.g. "Run #3"). */
  source: string;
  lines: GraphLine[];
};

/** #861's saved-graph file: each topic's lines, as [time ms, value] pairs. */
type SavedGraphFile = {
  name: string;
  graph: {
    version: 1;
    source: string;
    series: { topic: string; unit: string; lines: [number, number | null][][] }[];
  };
};

/** The key the graph gives a topic's value, which matches a saved line to its live one. */
export const lineKey = ({ topic, index }: Pick<GraphLine, 'topic' | 'index'>): string => `${topic} ${index}`;

/** Every line of the topics on screen, leaving out any with nothing shown. */
export const snapshotLines = (dataTypes: readonly DataType[], shown: readonly ObservableGraphInfo[]): GraphLine[] =>
  shown.flatMap(({ label, updates }) =>
    updates.value.flatMap((line: GraphData[], index) =>
      line.length === 0
        ? []
        : [
            {
              topic: label,
              unit: dataTypes.find(({ name }) => name === label)?.unit ?? '',
              index,
              points: toPoints(line)
            }
          ]
    )
  );

const isPoint = (point: unknown): point is [number, number | null] =>
  Array.isArray(point) &&
  point.length === 2 &&
  typeof point[0] === 'number' &&
  (typeof point[1] === 'number' || point[1] === null);

const isSavedGraphFile = (file: unknown): file is SavedGraphFile => {
  const { name, graph } = (file ?? {}) as Partial<SavedGraphFile>;
  return (
    typeof name === 'string' &&
    graph?.version === 1 &&
    typeof graph.source === 'string' &&
    Array.isArray(graph.series) &&
    graph.series.every(
      (series) =>
        typeof series?.topic === 'string' &&
        typeof series.unit === 'string' &&
        Array.isArray(series.lines) &&
        series.lines.every((line: unknown) => Array.isArray(line) && line.every(isPoint))
    )
  );
};

/** Reads one of #861's exported files as a graph to save, or null if it isn't one or has no points. */
export const parseSavedGraphFile = (text: string): GraphToSave | null => {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isSavedGraphFile(file)) return null;
  const lines = file.graph.series.flatMap(({ topic, unit, lines }) =>
    lines.flatMap((line, index) =>
      // JSON writes NaN as null; as a number again it would be 0
      line.length === 0 ? [] : [{ topic, unit, index, points: toPoints(line.map(([x, y]) => ({ x, y: y ?? NaN }))) }]
    )
  );
  return lines.length ? { name: file.name, source: file.graph.source, lines } : null;
};

/** A graph as #861's file, in pieces for a Blob, so a long Run's text is never one string. */
export const savedGraphFileParts = ({
  id,
  savedAt,
  name,
  source,
  lines
}: GraphToSave & { id: number; savedAt: number }): string[] => {
  const parts = [
    `{"id":${id},"name":${JSON.stringify(name)},"savedAt":${savedAt},` +
      `"graph":{"version":1,"source":${JSON.stringify(source)},"series":[`
  ];
  lines.forEach(({ topic, unit, index, points: { times, values } }, i) => {
    const previous = lines[i - 1]?.topic === topic ? lines[i - 1].index : undefined;
    if (previous === undefined) {
      if (i > 0) parts.push(']},');
      parts.push(`{"topic":${JSON.stringify(topic)},"unit":${JSON.stringify(unit)},"lines":[`);
    } else parts.push(',');
    // A value with nothing saved keeps its place, or the ones after it would come back as other values of the topic
    parts.push('[],'.repeat(index - (previous ?? -1) - 1), '[');
    for (let from = 0; from < times.length; from += 10_000) {
      const pairs = Array.from(times.subarray(from, from + 10_000), (t, j) => {
        const value = values[from + j];
        return `[${t},${Number.isFinite(value) ? value : null}]`;
      });
      parts.push((from > 0 ? ',' : '') + pairs.join());
    }
    parts.push(']');
  });
  parts.push(lines.length ? ']}]}}' : ']}}');
  return parts;
};

/** A size for people: 25.6 MB, 128 MB, 2.3 GB. */
export const formatBytes = (bytes: number): string => {
  const [unit, size] =
    bytes < 1e6
      ? (['KB', Math.max(1, bytes / 1e3)] as const)
      : bytes < 1e9
        ? (['MB', bytes / 1e6] as const)
        : (['GB', bytes / 1e9] as const);
  return `${size.toFixed(unit === 'KB' || size >= 100 ? 0 : 1)} ${unit}`;
};
