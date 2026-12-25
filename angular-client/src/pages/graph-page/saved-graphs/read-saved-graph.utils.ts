import { SavedGraph, SavedLine, unpackSavedGraph } from './saved-graph-file.utils';

/** The JSON #861 saves and exports: each line as `[time ms, value]` pairs. */
type SavedGraphJson = {
  name: string;
  savedAt: number;
  graph: { version: 1; source: string; series: { topic: string; unit: string; lines: [number, number][][] }[] };
};

/** Reads a saved graph file, packed or #861's JSON, or throws an Error whose message says why it can't. */
export async function readSavedGraph(file: Uint8Array): Promise<SavedGraph> {
  return file[0] === '{'.charCodeAt(0) ? readJson(file) : unpackSavedGraph(file);
}

function readJson(file: Uint8Array): SavedGraph {
  const saved = parse(new TextDecoder().decode(file));
  if (!saved) throw new Error('Not a saved graph');
  const { name, savedAt, graph } = saved;
  return {
    name,
    savedAt,
    source: graph.source,
    series: graph.series.map(({ topic, unit, lines }) => ({ topic, unit, lines: lines.map(plainLine) }))
  };
}

function parse(text: string): SavedGraphJson | undefined {
  try {
    const saved = JSON.parse(text) as SavedGraphJson;
    return saved.graph?.version === 1 && Array.isArray(saved.graph.series) ? saved : undefined;
  } catch {
    return undefined;
  }
}

/** A line as #1099 holds it, 16 bytes a point: unpacked, so the two formats can be compared on the page. */
const plainLine = (points: [number, number][]): SavedLine => ({
  times: { base: 0, raw: Float64Array.from(points, ([time]) => time) },
  values: { raw: Float64Array.from(points, ([, value]) => value), divisor: 1 }
});
