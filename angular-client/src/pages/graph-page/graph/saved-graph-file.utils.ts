import { MIN_X_RANGE_MS } from './graph-chart.utils';
import { SavedGraph, SavedSeries } from './saved-chart.utils';

/** One line's `[time ms, value]` pairs as a series, or null if they aren't numbers in time order. */
function toSeries(key: string, line: unknown): SavedSeries | null {
  if (!Array.isArray(line)) return null;
  const times = new Float64Array(line.length);
  const values = new Float64Array(line.length);
  for (const [i, point] of line.entries()) {
    if (!Array.isArray(point) || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) return null;
    if (i > 0 && point[0] < times[i - 1]) return null;
    [times[i], values[i]] = point;
  }
  return { key, times, values };
}

/**
 * Reads a saved graph from a file #861's prototype exported (`{ name, graph: { version: 1, series: [{ topic, lines }] }
 * }`), or null if it isn't one, or has nothing to draw. Points are taken exactly as they are in the file.
 */
export function parseSavedGraphFile(text: string): Pick<SavedGraph, 'name' | 'series'> | null {
  let file: { name?: unknown; graph?: { version?: unknown; series?: unknown } } | null;
  try {
    file = JSON.parse(text);
  } catch {
    return null;
  }
  const topics = file?.graph?.series;
  if (typeof file?.name !== 'string' || file.graph?.version !== 1 || !Array.isArray(topics)) return null;
  const series: SavedSeries[] = [];
  for (const topic of topics) {
    if (typeof topic?.topic !== 'string' || !Array.isArray(topic.lines)) return null;
    for (const [i, line] of topic.lines.entries()) {
      // Keyed as the graph keys the topic's live series
      const parsed = toSeries(`${topic.topic} ${i}`, line);
      if (!parsed) return null;
      if (parsed.times.length) series.push(parsed);
    }
  }
  return series.length ? { name: file.name, series } : null;
}

/**
 * Lays saved graphs side by side from `start`: each is drawn later by an offset that puts its first point there, and the
 * window is as long as the longest. Only where they are drawn changes; their points keep their saved times.
 */
export function layOut(
  graphs: readonly SavedGraph[],
  start: number
): { graphs: SavedGraph[]; xWindow: { min: number; max: number } } {
  let longest = MIN_X_RANGE_MS;
  const laid = graphs.map((graph) => {
    const first = Math.min(...graph.series.map(({ times }) => times[0]));
    const last = Math.max(...graph.series.map(({ times }) => times[times.length - 1]));
    longest = Math.max(longest, last - first);
    return { ...graph, offsetMs: start - first };
  });
  return { graphs: laid, xWindow: { min: start, max: start + longest } };
}
