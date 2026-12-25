import { computed, signal } from '@angular/core';
import { SERIES_COLORS } from '../graph/graph-chart.utils';
import { SavedSeries } from '../graph/saved-chart.utils';
import { inTimeOrder, timeAt } from './packed-columns.utils';
import { SavedGraph } from './saved-graph-file.utils';

/** A saved graph open on the page. */
export type OpenSavedGraph = {
  id: number;
  name: string;
  /** Its own color, for telling Runs apart when they show the same topic. */
  color: string;
  shown: boolean;
  /** When its first and last points were taken (epoch ms); undefined when it has none. */
  span: Span | undefined;
  points: number;
  /** Its file's size. */
  bytes: number;
  series: SavedGraph['series'];
};

type Span = { min: number; max: number };

/** A saved graph as read from a file of `bytes`. */
export type SavedGraphFile = { graph: SavedGraph; bytes: number };

/** The color of the first line on the graph, so a saved graph takes it last. */
const [firstLiveColor, ...otherColors] = SERIES_COLORS;
const GRAPH_COLORS = [...otherColors, firstLiveColor];

/**
 * The saved graphs open over a graph, as signals: which show, which of their topics, and the lines and x window to
 * draw. To compare Runs taken at different times their starts are lined up, with each other and with what is on the
 * graph under them; a line moves by drawing its times from another base, so its saved times are never changed.
 */
export function createOpenSavedGraphs() {
  const graphs = signal<readonly OpenSavedGraph[]>([]);
  const shownTopics = signal<ReadonlySet<string>>(new Set());
  /** Where the graphs' starts are lined up (epoch ms), such as a live Run's; undefined for the first graph's own. */
  const startAt = signal<number | undefined>(undefined);
  /** Draws every graph at the times it was saved from, rather than lined up. */
  const atOwnTimes = signal(false);
  let nextId = 0;

  const topics = computed(() => [...new Set(graphs().flatMap(({ series }) => series.map(({ topic }) => topic)))]);
  const coloredByGraph = computed(() => topics().filter((topic) => shownTopics().has(topic)).length === 1);
  const start = computed(() => startAt() ?? graphs().find(({ span }) => span)?.span?.min ?? 0);
  /** How far a graph is drawn from its own times. */
  const shiftOf = ({ span }: OpenSavedGraph) => (atOwnTimes() || !span ? 0 : start() - span.min);

  const series = computed(() =>
    graphs()
      .filter(({ shown }) => shown)
      .flatMap((graph) => {
        const shift = shiftOf(graph);
        return graph.series
          .filter(({ topic }) => shownTopics().has(topic))
          .flatMap(({ topic, lines }) =>
            lines.map(({ times, values }, i): SavedSeries => {
              return {
                key: `${topic} ${i}`,
                times: { base: times.base + shift, raw: times.raw },
                values,
                color: coloredByGraph() ? graph.color : undefined
              };
            })
          );
      })
  );

  /** The times every open graph fits in, as drawn; undefined with none open. */
  const xWindow = computed((): Span | undefined => {
    const spans = graphs().flatMap((graph) => {
      const shift = shiftOf(graph);
      return graph.span ? [{ min: graph.span.min + shift, max: graph.span.max + shift }] : [];
    });
    if (!spans.length) return undefined;
    return { min: Math.min(...spans.map(({ min }) => min)), max: Math.max(...spans.map(({ max }) => max)) };
  });

  /** Opens graphs, showing the topics already shown; for the first ones, those `onGraph`, or else their first. */
  function add(opened: readonly SavedGraphFile[], onGraph: readonly string[] = []): void {
    for (const { graph, bytes } of opened) {
      const names = graph.series.map(({ topic }) => topic);
      if (!graphs().length) shownTopics.set(new Set(names.filter((topic) => onGraph.includes(topic))));
      if (names.length && !names.some((topic) => shownTopics().has(topic))) {
        shownTopics.update((shown) => new Set([...shown, names[0]]));
      }
      const used = new Set(graphs().map(({ color }) => color));
      const color = GRAPH_COLORS.find((free) => !used.has(free)) ?? GRAPH_COLORS[graphs().length % GRAPH_COLORS.length];
      const ordered = graph.series.map((topic) => ({ ...topic, lines: topic.lines.map(inTimeOrder) }));
      graphs.update((open) => [
        ...open,
        { id: nextId++, name: graph.name, color, shown: true, bytes, series: ordered, ...measure(ordered) }
      ]);
    }
  }

  function toggleTopic(topic: string): void {
    const shown = new Set(shownTopics());
    if (!shown.delete(topic)) shown.add(topic);
    shownTopics.set(shown);
  }

  return {
    graphs: graphs.asReadonly(),
    /** Every topic the open graphs have, and those that show. */
    topics,
    shownTopics: shownTopics.asReadonly(),
    /** Whether each graph's lines are in its own color, as when just one topic shows, or in their topics'. */
    coloredByGraph,
    startAt,
    atOwnTimes,
    series,
    xWindow,
    add,
    toggleTopic,
    showTopics: (names: readonly string[]) => shownTopics.set(new Set(names)),
    toggle: (id: number) =>
      graphs.update((open) => open.map((graph) => (graph.id === id ? { ...graph, shown: !graph.shown } : graph))),
    close: (id: number) => graphs.update((open) => open.filter((graph) => graph.id !== id)),
    closeAll: () => graphs.set([])
  };
}

export type OpenSavedGraphs = ReturnType<typeof createOpenSavedGraphs>;

function measure(series: SavedGraph['series']): Pick<OpenSavedGraph, 'points' | 'span'> {
  const times = series.flatMap(({ lines }) => lines.map((line) => line.times)).filter(({ raw }) => raw.length);
  return {
    points: times.reduce((sum, { raw }) => sum + raw.length, 0),
    span: times.length
      ? {
          min: Math.min(...times.map((column) => timeAt(column, 0))),
          max: Math.max(...times.map((column) => timeAt(column, column.raw.length - 1)))
        }
      : undefined
  };
}
