/** One value of one topic in a saved graph, as scylla-server lists it: what it holds, but none of its points. */
export type SavedGraphLine = {
  id: number;
  topic: string;
  unit: string;
  /** Which of the topic's values, as a DataType can carry several. */
  valueIndex: number;
  pointCount: number;
  startMs: number;
  endMs: number;
};

/** A graph saved on scylla-server, whose points stay there. */
export type SavedGraph = {
  id: number;
  name: string;
  /** What was graphed, such as "Run #3". */
  source: string;
  savedAt: number;
  lines: SavedGraphLine[];
};

/** The recorded data to save: a whole Run's, or from one time to another (epoch ms, both included). */
export type RecordedSpan = { runId: number } | { fromMs: number; toMs: number };

/** Recorded data that is on the graph page, to save as a graph. */
export type RecordedGraph = {
  /** What it is, such as "Run #3". */
  source: string;
  topics: string[];
  span: RecordedSpan;
};

/** Some lines over one time window, in their own times. */
export type ViewWindow = { from: number; to: number; lineIds: number[] };

/** When a saved graph starts and ends, over all its lines. */
export function savedSpan({ lines }: SavedGraph): { startMs: number; endMs: number } {
  return {
    startMs: Math.min(...lines.map(({ startMs }) => startMs)),
    endMs: Math.max(...lines.map(({ endMs }) => endMs))
  };
}

/** The key the graph gives a line's series, live or saved. */
export const seriesKey = ({ topic, valueIndex }: SavedGraphLine): string => `${topic} ${valueIndex}`;
