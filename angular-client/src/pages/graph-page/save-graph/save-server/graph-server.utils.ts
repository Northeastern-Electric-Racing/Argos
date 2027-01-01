import { type SavedGraph, toGraphInfo } from '../saved-graph.utils';

/** A graph as scylla-server stores it: each topic's lines are its values' `[time ms, value]` pairs, one line per value. */
export interface ServerGraph {
  version: 1;
  source: string;
  series: { topic: string; unit: string; lines: [number, number][][] }[];
}

/** A saved graph as scylla-server lists it. */
export interface ServerGraphSummary {
  id: number;
  name: string;
  savedAt: number;
}

export const toServerGraph = ({ source, series }: SavedGraph): ServerGraph => ({
  version: 1,
  source,
  series: toGraphInfo(series).map(({ label, updates }) => ({
    topic: label,
    unit: '',
    // from() also visits the gaps left by unsaved values
    lines: Array.from(updates.value, (line = []) => line.map(({ x, y }): [number, number] => [x, y]))
  }))
});

export const fromServerGraph = ({ source, series }: ServerGraph): SavedGraph => ({
  source,
  multipleYAxes: false,
  yMin: null,
  yMax: null,
  series: series.flatMap(({ topic, lines }) =>
    lines
      .map((line, index) => ({ topic, index, points: line.map(([x, y]) => ({ x, y })) }))
      .filter(({ points }) => points.length > 0)
  )
});
