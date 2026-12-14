import { BehaviorSubject } from 'rxjs';
import { fromCsvText, splitCsvLine } from 'src/utils/csv.utils';
import { GraphData, ObservableGraphInfo } from 'src/utils/types.utils';

/** One line of a saved graph: one of a topic's values over time. */
export interface SavedSeries {
  topic: string;
  /** Which of the topic's values the line shows: a topic can carry several, e.g. an accelerometer's x, y and z. */
  index: number;
  points: GraphData[];
}

/** A graph saved to a file: its data at full resolution, and the view settings it was drawn with. */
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

/** The graph as JSON: compact [time, value] pairs, so a Run's worth of points stays a workable size. */
export function savedGraphToJson(graph: SavedGraph): string {
  return JSON.stringify({
    format: FORMAT,
    version: 1,
    source: graph.source,
    savedAt: new Date().toISOString(),
    view: { multipleYAxes: graph.multipleYAxes, yMin: graph.yMin, yMax: graph.yMax },
    series: graph.series.map(({ topic, index, points }) => ({
      topic,
      index,
      // JSON has no NaN: it would be written as null
      points: points.filter(({ x, y }) => Number.isFinite(x) && Number.isFinite(y)).map(({ x, y }) => [x, y])
    }))
  });
}

/**
 * Reads a graph saved as JSON, or a Save CSV export (by any other name: the page's file input takes only .json and
 * .csv); throws an Error that says what is wrong.
 */
export function parseSavedGraph(text: string, filename: string): SavedGraph {
  return filename.toLowerCase().endsWith('.json') ? parseJson(text) : parseCsv(text, filename);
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

function parseJson(text: string): SavedGraph {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    throw new Error('The file is not valid JSON');
  }
  const { format, source, view, series } = (file ?? {}) as Record<string, unknown>;
  if (format !== FORMAT || !Array.isArray(series)) throw new Error('The file is not an Argos graph');
  const { multipleYAxes, yMin, yMax } = (view ?? {}) as Record<string, unknown>;
  return {
    source: typeof source === 'string' ? source : '',
    multipleYAxes: multipleYAxes === true,
    yMin: typeof yMin === 'number' ? yMin : null,
    yMax: typeof yMax === 'number' ? yMax : null,
    series: series.map(parseJsonSeries)
  };
}

function parseJsonSeries(entry: unknown, i: number): SavedSeries {
  const { topic, index, points } = (entry ?? {}) as Record<string, unknown>;
  if (typeof topic !== 'string' || topic === '' || !isIndex(index) || !Array.isArray(points) || !points.every(isJsonPoint)) {
    throw new Error(`Series ${i + 1} is not a topic, a value index and a list of [time, value] pairs`);
  }
  // A null value is a NaN, which JSON cannot hold
  return { topic, index, points: points.flatMap(([x, y]) => (y === null ? [] : [{ x, y }])) };
}

const isIndex = (index: unknown): index is number => Number.isInteger(index) && (index as number) >= 0;

const isJsonPoint = (point: unknown): point is [number, number | null] =>
  Array.isArray(point) &&
  point.length === 2 &&
  Number.isFinite(point[0]) &&
  (point[1] === null || Number.isFinite(point[1]));

/** A Save CSV column title (seriesTitle): "<topic>" for a topic's first value, "<topic> <index>" for another. */
const COLUMN_TITLE = /^(\S+?)(?: (\d+))?$/;

/** A time with a zone: one without is read in local time, as a spreadsheet writes it on re-save. */
const ZONED_TIME = /(?:Z|[+-]\d\d:\d\d)$/;

function parseCsv(text: string, filename: string): SavedGraph {
  const lines = text.split(/\r?\n/);
  const [timeHead, ...titles] = splitCsvLine(lines[0]);
  if (timeHead !== 'time') throw new Error('Expected a time column first, as Save CSV writes it');

  const series = titles.map((title): SavedSeries => {
    const match = COLUMN_TITLE.exec(fromCsvText(title));
    if (!match) throw new Error(`Column "${title}" is not a topic, or a topic and a value index`);
    return { topic: match[1], index: Number(match[2] ?? 0), points: [] };
  });
  series.forEach(({ topic, index }, c) => {
    if (series.findIndex((other) => other.topic === topic && other.index === index) !== c) {
      throw new Error(`Column "${titles[c]}" repeats an earlier column`);
    }
  });

  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '') continue;
    const [time, ...cells] = splitCsvLine(lines[i]);
    const x = ZONED_TIME.test(time) ? Date.parse(time) : NaN;
    if (Number.isNaN(x)) throw new Error(`Line ${i + 1}: "${time}" is not an ISO 8601 time with a Z or UTC offset`);
    cells.forEach((cell, c) => {
      if (cell.trim() === '' || c >= series.length) return;
      const y = Number(cell);
      // Save CSV writes a value that is not a number as NaN
      if (Number.isFinite(y)) series[c].points.push({ x, y });
      else if (Number.isNaN(y) && cell.trim() !== 'NaN') throw new Error(`Line ${i + 1}: "${cell}" is not a number`);
    });
  }

  return { source: filename, multipleYAxes: false, yMin: null, yMax: null, series };
}
