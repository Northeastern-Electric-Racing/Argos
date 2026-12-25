import { thinToColumns, visibleSlice } from 'src/pages/graph-page/graph/saved-chart.utils';
import { SavedGraph, SavedGraphLine } from 'src/utils/saved-graph.utils';
import { ViewWindow } from './saved-overlay';
import { Points, SeenLine } from './saved-view.utils';

/** A column in scylla-server's packing (saved_points.rs): `scaled` whole numbers over 10^`decimals`. */
export function packColumn(decimals: number, scaled: number[]): number[] {
  const out = [decimals];
  let previous = 0;
  for (const n of scaled) {
    const difference = BigInt(n - previous);
    previous = n;
    let zigzag = difference >= 0n ? difference * 2n : -difference * 2n - 1n;
    for (; zigzag >= 128n; zigzag >>= 7n) out.push(Number(zigzag & 127n) | 128);
    out.push(Number(zigzag));
  }
  return out;
}

const rawColumn = (numbers: ArrayLike<number>): number[] => [255, ...new Uint8Array(Float64Array.from(numbers).buffer)];
const u32 = (n: number): number[] => [...new Uint8Array(Uint32Array.of(n).buffer)];

/** A line's answer in a view's body, its columns packed as given. */
export function packedLine(saved: number, count: number, times: number[], values: number[]): number[] {
  return [...u32(saved), ...u32(4 + times.length + values.length), ...u32(count), ...times, ...values];
}

/** A view's body as scylla-server would answer it. */
export function viewBody(lines: SeenLine[]): ArrayBuffer {
  const bytes = lines.flatMap(({ saved, times, values }) =>
    packedLine(saved, times.length, rawColumn(times), rawColumn(values))
  );
  return Uint8Array.from(bytes).buffer;
}

/** Points from `[time, value]` pairs. */
export const pointsOf = (pairs: [number, number][]): Points => ({
  times: Float64Array.from(pairs, ([t]) => t),
  values: Float64Array.from(pairs, ([, v]) => v)
});

/** A saved graph for specs, with its lines' points for a fake server to answer views from. */
export function savedGraph(id: number, startMs: number, lines: Record<string, Points>): SavedGraphWithPoints {
  const points = new Map<number, Points>();
  const listed = Object.entries(lines).map(([topic, line], i): SavedGraphLine => {
    const { times } = line;
    points.set(id * 100 + i, { times: times.map((t) => t + startMs), values: line.values });
    return {
      id: id * 100 + i,
      topic,
      unit: 'V',
      valueIndex: 0,
      pointCount: times.length,
      startMs: startMs + times[0],
      endMs: startMs + times[times.length - 1]
    };
  });
  return { graph: { id, name: `Graph ${id}`, source: `Run #${id}`, savedAt: 1, lines: listed }, points };
}

export type SavedGraphWithPoints = { graph: SavedGraph; points: Map<number, Points> };

/** Answers views as scylla-server does: every point where a plot can show that many, else thinned to its columns. */
export function fakeServer(graphs: SavedGraphWithPoints[]) {
  const points = new Map(graphs.flatMap((graph) => [...graph.points]));
  const asked: { columns: number; windows: ViewWindow[] }[] = [];
  const see = (id: number, from: number, to: number, columns: number): SeenLine => {
    const line = points.get(id);
    if (!line) return { saved: 0, ...pointsOf([]) };
    const { times, values } = line;
    const { start, end } = visibleSlice(times, from, to);
    const saved = end - start;
    if (saved <= 4 * columns) return { saved, times: times.slice(start, end), values: values.slice(start, end) };
    const thinned = thinToColumns(times, values, start, end, { min: from, max: to, width: columns });
    return { saved, ...pointsOf(thinned.map(({ x, y }) => [x, y])) };
  };
  return {
    asked,
    points,
    fetchView: async (columns: number, windows: ViewWindow[]) => {
      asked.push({ columns, windows: windows.map(({ from, to, lineIds }) => ({ from, to, lineIds })) });
      const seen = windows.flatMap(({ from, to, lineIds }) => lineIds.map((id) => see(id, from, to, columns)));
      return new Response(viewBody(seen));
    }
  };
}
