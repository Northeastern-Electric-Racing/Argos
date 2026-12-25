import { SavedSeries } from 'src/pages/graph-page/graph/saved-chart.utils';

/** A graph as #861's scylla-server sends it, whole, as JSON. */
export type WholeGraph = {
  id: number;
  name: string;
  graph: { series: { topic: string; lines: [number, number][][] }[] };
};

/** A whole graph's series as #1099 holds them: two flat arrays each, which is all that is kept of the JSON. */
export function toSavedSeries({ graph }: WholeGraph): SavedSeries[] {
  return graph.series.flatMap(({ topic, lines }) =>
    lines.map((line, i) => ({
      key: `${topic} ${i}`,
      times: Float64Array.from(line, ([time]) => time),
      values: Float64Array.from(line, ([, value]) => value)
    }))
  );
}
