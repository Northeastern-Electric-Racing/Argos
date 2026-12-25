import { SavedLayer, SavedSeries } from '../graph/saved-chart.utils';
import { ShownLine } from './graph-reader';
import { OpenGraph } from './saved-graphs.service';

/** How long a graph's Run lasted, in ms. */
const durationOf = ({ reader: { header } }: OpenGraph) => header.end - header.start;

/** When the open graphs' starts are drawn: `at`, or the first opened graph's own start. */
export const overlayStart = (open: readonly OpenGraph[], at?: number): number => at ?? open[0]?.reader.header.start ?? 0;

/** The time the open graphs span, hidden ones too, so hiding one doesn't move the rest. */
export function overlayWindow(open: readonly OpenGraph[], at?: number): { min: number; max: number } | undefined {
  if (open.length === 0) return undefined;
  const min = overlayStart(open, at);
  // One lone sample still needs a second of axis
  return { min, max: min + Math.max(1000, ...open.map(durationOf)) };
}

/**
 * The open graphs as the chart draws them, their starts lined up so that Runs compare: each is drawn later or earlier
 * than its times, which stay as saved. Only the topics wanted are drawn, and loaded. One graph takes its topics'
 * colors; several take a color each.
 */
export function overlayLayers(
  open: readonly OpenGraph[],
  { at, wanted = () => true }: { at?: number; wanted?: (topic: string) => boolean } = {}
): SavedLayer[] {
  const start = overlayStart(open, at);
  return open
    .filter(({ hidden }) => !hidden)
    .map(({ id, color, reader }): SavedLayer => {
      const shiftMs = start - reader.header.start;
      let last: { lines: readonly ShownLine[]; series: SavedSeries[] } | undefined;
      return {
        keys: reader.header.lines.filter(({ topic }) => wanted(topic)).map(({ topic, index }) => `${topic} ${index}`),
        version: reader.version,
        series({ min, max, width }) {
          const lines = reader.lines({ min: min - shiftMs, max: max - shiftMs, width }, wanted);
          // The reader gives the same lines until the view or their detail changes
          if (last?.lines !== lines) {
            const series = lines.map(({ topic, index, times, values, whole, savedInView }) => ({
              id: `${id}: ${topic} ${index}`,
              key: `${topic} ${index}`,
              times,
              values,
              shiftMs,
              color: open.length > 1 ? color : undefined,
              savedInView: whole ? undefined : savedInView
            }));
            last = { lines, series };
          }
          return last.series;
        }
      };
    });
}
