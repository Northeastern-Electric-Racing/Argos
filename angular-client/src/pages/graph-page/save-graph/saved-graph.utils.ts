import { GraphData } from 'src/utils/types.utils';

/** One line of a saved graph: one of a topic's values over time. */
export interface SavedSeries {
  topic: string;
  /** Which of the topic's values the line shows: a topic can carry several, e.g. an accelerometer's x, y and z. */
  index: number;
  points: GraphData[];
}

/** A graph's data and view settings: enough to draw it again with no database behind it (spike #860's file format). */
export interface SavedGraph {
  /** What the graph showed, e.g. "Run #12": kept as text, since run ids restart after a database wipe. */
  source: string;
  multipleYAxes: boolean;
  yMin: number | null;
  yMax: number | null;
  /** The graph's lines in legend order. */
  series: SavedSeries[];
}

const FORMAT = 'argos-graph';
/** More values than any DataType carries; a larger index would make a huge array. */
const MAX_INDEX = 255;

/** The graph as JSON, points as compact [time, value] pairs. Every way to save a graph carries this. */
export function savedGraphToJson({ source, multipleYAxes, yMin, yMax, series }: SavedGraph): string {
  return JSON.stringify({
    format: FORMAT,
    version: 1,
    source,
    view: { multipleYAxes, yMin, yMax },
    series: series.map(({ topic, index, points }) => ({
      topic,
      index,
      // JSON has no NaN: it would be written as null
      points: points.filter(({ x, y }) => Number.isFinite(x) && Number.isFinite(y)).map(({ x, y }) => [x, y])
    }))
  });
}

/** Reads savedGraphToJson's text; throws an Error for the user when it isn't one. */
export function parseSavedGraph(text: string): SavedGraph {
  try {
    const { format, source, view, series } = JSON.parse(text);
    if (format !== FORMAT || !series.every(isSeries)) throw new Error('Wrong shape');
    return {
      source: String(source ?? ''),
      multipleYAxes: view?.multipleYAxes === true,
      yMin: Number.isFinite(view?.yMin) ? view.yMin : null,
      yMax: Number.isFinite(view?.yMax) ? view.yMax : null,
      series: series.map(({ topic, index, points }: { topic: string; index: number; points: [number, number][] }) => ({
        topic,
        index,
        points: points.map(([x, y]) => ({ x, y }))
      }))
    };
  } catch {
    throw new Error('This is not a saved Argos graph, or it is damaged.');
  }
}

function isSeries({ topic, index, points }: Record<string, unknown>): boolean {
  return (
    typeof topic === 'string' &&
    Number.isInteger(index) &&
    (index as number) >= 0 &&
    (index as number) <= MAX_INDEX &&
    Array.isArray(points) &&
    points.every((point) => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite))
  );
}

/** The lines as the graph takes them: each topic's values, in value order, with an empty line for one not saved. */
export function toTopicValues(series: readonly SavedSeries[]): Map<string, GraphData[][]> {
  const topics = new Map<string, GraphData[][]>();
  for (const { topic, index, points } of series) {
    const values = topics.get(topic) ?? [];
    while (values.length <= index) values.push([]);
    values[index] = points;
    topics.set(topic, values);
  }
  return topics;
}
