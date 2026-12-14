import { BehaviorSubject } from 'rxjs';
import { GraphData, ObservableGraphInfo } from 'src/utils/types.utils';
import { buildCsv } from './graph-chart.utils';

/** A graph saved to a file: its data at full resolution, and the view settings it was drawn with. */
export interface SavedGraph {
  /** What the graph showed, e.g. "Run #12": kept as text, since run ids restart after a database wipe. */
  source: string;
  savedAt: number;
  multipleYAxes: boolean;
  yMin: number | null;
  yMax: number | null;
  /** The graph's series in legend order, keyed as the graph keys them: "<topic> <value index>". */
  series: Map<string, GraphData[]>;
}

const FORMAT = 'argos-graph';

/** The graph as JSON: compact [time, value] pairs, so a Run's worth of points stays a workable size. */
export function savedGraphToJson(graph: SavedGraph): string {
  return JSON.stringify({
    format: FORMAT,
    version: 1,
    source: graph.source,
    savedAt: new Date(graph.savedAt).toISOString(),
    view: { multipleYAxes: graph.multipleYAxes, yMin: graph.yMin, yMax: graph.yMax },
    series: Array.from(graph.series, ([name, points]) => ({ name, points: points.map(({ x, y }) => [x, y]) }))
  });
}

/** The graph as the Save CSV table, after `#` lines that carry the source and view for reopening in Argos. */
export function savedGraphToCsv(graph: SavedGraph): string {
  const meta = [
    `# ${FORMAT} v1`,
    `# source: ${graph.source}`,
    `# savedAt: ${new Date(graph.savedAt).toISOString()}`,
    `# multipleYAxes: ${graph.multipleYAxes}`,
    `# yMin: ${graph.yMin ?? ''}`,
    `# yMax: ${graph.yMax ?? ''}`
  ];
  return meta.join('\r\n') + '\r\n' + buildCsv(graph.series);
}

/** Reads a graph saved as JSON or CSV (with or without the `#` lines); throws an Error that says what is wrong. */
export function parseSavedGraph(text: string, filename: string): SavedGraph {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.json')) return parseJson(text);
  if (lower.endsWith('.csv')) return parseCsv(text, filename);
  throw new Error('Expected a .json or .csv file');
}

/** The series as the graph takes them: one entry per topic, its values at their index (unsaved ones left out). */
export function toGraphInfo(series: ReadonlyMap<string, GraphData[]>): ObservableGraphInfo[] {
  const topics = new Map<string, GraphData[][]>();
  for (const [key, points] of series) {
    const split = key.lastIndexOf(' ');
    const topic = key.slice(0, split);
    const values = topics.get(topic) ?? [];
    values[Number(key.slice(split + 1))] = points;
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
  const { format, source, savedAt, view, series } = (file ?? {}) as Record<string, unknown>;
  if (format !== FORMAT || !Array.isArray(series)) throw new Error('The file is not an Argos graph');
  const { multipleYAxes, yMin, yMax } = (view ?? {}) as Record<string, unknown>;
  return {
    source: typeof source === 'string' ? source : '',
    savedAt: Date.parse(String(savedAt)),
    multipleYAxes: multipleYAxes === true,
    yMin: typeof yMin === 'number' ? yMin : null,
    yMax: typeof yMax === 'number' ? yMax : null,
    series: new Map(
      series.map(({ name, points }: { name: unknown; points: unknown }) => {
        if (typeof name !== 'string' || !Array.isArray(points) || !points.every(isPoint)) {
          throw new Error(`Series ${JSON.stringify(name)} is not a list of [time, value] pairs`);
        }
        return [name, points.map(([x, y]) => ({ x, y }))];
      })
    )
  };
}

const isPoint = (point: unknown): point is [number, number] =>
  Array.isArray(point) && point.length === 2 && point.every(Number.isFinite);

function parseCsv(text: string, filename: string): SavedGraph {
  const lines = text.split(/\r?\n/);
  const meta = new Map<string, string>();
  let row = 0;
  for (; lines[row]?.startsWith('#'); row++) {
    // A spreadsheet that re-saves the file pads these lines with empty cells
    const match = /^#\s*(\w+):\s?(.*?),*$/.exec(lines[row]);
    if (match) meta.set(match[1], match[2]);
  }

  const [timeHead, ...titles] = splitCsvLine(lines[row] ?? '');
  if (timeHead !== 'time') throw new Error('Expected a time column first, as Save CSV writes it');
  // Save CSV titles a single-value topic's series by its topic alone (seriesTitle)
  const keys = titles.map((title) => (/ \d+$/.test(title) ? title : `${title} 0`));
  const series = new Map<string, GraphData[]>(keys.map((key) => [key, []]));

  for (let i = row + 1; i < lines.length; i++) {
    if (lines[i].trim() === '') continue;
    const [time, ...cells] = splitCsvLine(lines[i]);
    const x = Date.parse(time);
    if (Number.isNaN(x)) throw new Error(`Line ${i + 1}: "${time}" is not an ISO 8601 time`);
    cells.forEach((cell, c) => {
      if (cell.trim() === '' || c >= keys.length) return;
      const y = Number(cell);
      if (!Number.isFinite(y)) throw new Error(`Line ${i + 1}: "${cell}" is not a number`);
      series.get(keys[c])!.push({ x, y });
    });
  }

  const number = (value?: string) => (value ? Number(value) : null);
  return {
    source: meta.get('source') ?? filename,
    savedAt: Date.parse(meta.get('savedAt') ?? '') || Date.now(),
    multipleYAxes: meta.get('multipleYAxes') === 'true',
    yMin: number(meta.get('yMin')),
    yMax: number(meta.get('yMax')),
    series
  };
}

/** One CSV line's fields, unquoted, with the leading ' that guards a formula-like text field removed. */
function splitCsvLine(line: string): string[] {
  const fields = Array.from(line.matchAll(/(?:^|,)("(?:[^"]|"")*"|[^,]*)/g), ([, field]) =>
    field.startsWith('"') ? field.slice(1, -1).replace(/""/g, '"') : field
  );
  return fields.map((field) => (/^'[=+\-@\t\r]/.test(field) ? field.slice(1) : field));
}
