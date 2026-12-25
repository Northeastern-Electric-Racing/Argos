import { computed, signal } from '@angular/core';
import { SERIES_COLORS } from 'src/pages/graph-page/graph/graph-chart.utils';
import { SavedLine, SavedView } from 'src/pages/graph-page/graph/saved-chart.utils';
import { SavedGraph, SavedGraphLine, savedSpan, seriesKey, ViewWindow } from 'src/utils/saved-graph.utils';
import { GraphData } from 'src/utils/types.utils';
import {
  covers,
  extentOf,
  heldSlices,
  isWhole,
  LineView,
  nearestPoint,
  readView,
  Stretch,
  toGraphData
} from './saved-view.utils';

/** A saved graph open over the plot. */
export type OpenGraph = {
  graph: SavedGraph;
  color: string;
  /** How much later the user drew it than lined up at its start. */
  nudgeMs: number;
};

/** A topic some open graph has a line of. */
export type OverlayTopic = { key: string; topic: string; unit: string; color: string; shown: boolean };

/**
 * Open graphs' colors, when colored by graph. Not in SERIES_COLORS' order, so that the first ones differ from the
 * first live series', which are drawn over them.
 */
const GRAPH_COLORS = [2, 1, 6, 5, 8, 7, 4, 3, 9, 0].map((i) => SERIES_COLORS[i]);

/** The most points scylla-server sends per column of a view; it sends every point of a view with no more than these. */
const POINTS_PER_COLUMN = 4;
/** Views are thinned to a multiple of this, so the plot can widen a little (as its axis labels change) without a refetch. */
const COLUMN_STEP = 64;
const RETRY_MS = 3000;
/**
 * The least time between requests. A view that jumps is asked for at once; one that keeps moving, as in a pan, is asked
 * for a few times a second, since each answer is all of it again, on the link live data comes over.
 */
const SPACING_MS = 150;
/** How far past either end of a line, in pixels, the pointer still reads its last point. */
const HOVER_SNAP_PX = 8;

/** What the browser holds of a line: the whole of it thinned to the plot, and the part last zoomed into in detail. */
type Held = { overview?: Stretch; detail?: Stretch };
type Request = ViewWindow & { part: keyof Held; columnMs: number };

/**
 * The saved graphs open over the plot. Their points stay on scylla-server: whatever the plot shows is asked for in one
 * request, thinned there to the plot's width, and dropped once the plot shows something else. Until it arrives the
 * lines are drawn from what is held, coarser, so a zoom always answers at once.
 *
 * Every line starts where the first graph does (or at `lineUpAt`), so Runs from different days can be compared. That only
 * shifts where they are drawn; the points keep their own times.
 */
export function createSavedOverlay(source: {
  /** Asks scylla-server for some lines' points, thinned to `columns` pixel columns each. */
  fetchView: (columns: number, windows: ViewWindow[]) => Promise<Response>;
  /** Told of a graph closed because it is no longer on the server. */
  onGone: (graph: SavedGraph) => void;
}) {
  const graphs = signal<readonly OpenGraph[]>([]);
  const hidden = signal<ReadonlySet<string>>(new Set());
  const colorChoice = signal<'graph' | 'topic' | undefined>(undefined);
  const lineUpTime = signal<number | undefined>(undefined);
  const view = signal<SavedView | undefined>(undefined);
  const hoveredMs = signal<number | undefined>(undefined);
  const loading = signal(false);
  const problem = signal<string | undefined>(undefined);
  const held = new Map<number, Held>();
  /** Bumped when points arrive, as signals can't see into `held`. */
  const heldVersion = signal(0);
  /** Bumped when held points nothing draws are let go of, which needs no redraw. */
  const dropVersion = signal(0);
  let fetching = false;
  let askedAt = -Infinity;
  /** The next load, when one is due. */
  let due: ReturnType<typeof setTimeout> | undefined;

  const colorBy = computed(() => colorChoice() ?? (graphs().length > 1 ? 'graph' : 'topic'));

  const topics = computed((): OverlayTopic[] => {
    const lines = new Map<string, SavedGraphLine>();
    for (const line of graphs().flatMap(({ graph }) => graph.lines)) {
      if (!lines.has(seriesKey(line))) lines.set(seriesKey(line), line);
    }
    return [...lines].map(([key, { topic, unit }], i) => ({
      key,
      topic,
      unit,
      color: SERIES_COLORS[i % SERIES_COLORS.length],
      shown: !hidden().has(key)
    }));
  });

  /** Where on the live time axis the open graphs start. */
  const originMs = computed(() => {
    const [first] = graphs();
    return first && (lineUpTime() ?? savedSpan(first.graph).startMs);
  });

  /** The lines shown, each with how much later than its own times it is drawn. */
  const shown = computed(() => {
    const byKey = new Map(topics().map((topic) => [topic.key, topic]));
    return graphs().flatMap((open) => {
      const shiftMs = originMs()! - savedSpan(open.graph).startMs + open.nudgeMs;
      return open.graph.lines
        .map((line) => ({ open, line, shiftMs, topic: byKey.get(seriesKey(line))! }))
        .filter(({ topic }) => topic.shown);
    });
  });

  /** A view on the live time axis as one line sees it. */
  const seenBy = ({ min, max, width }: SavedView, shiftMs: number): LineView => ({
    min: min - shiftMs,
    max: max - shiftMs,
    columnMs: (max - min) / width
  });

  const slicesOf = (line: SavedGraphLine, lineView: LineView) => {
    const { overview, detail } = held.get(line.id) ?? {};
    return heldSlices(overview, detail, lineView);
  };

  const lines = computed((): SavedLine[] => {
    heldVersion();
    const byTopic = colorBy() === 'topic';
    return shown().map(({ open, line, shiftMs, topic }) => ({
      id: String(line.id),
      key: topic.key,
      shiftMs,
      color: byTopic ? topic.color : open.color,
      colorsLive: byTopic,
      points: ({ min, max, width }) => toGraphData(slicesOf(line, { min, max, columnMs: (max - min) / width })),
      extent: (min, max) => extentOf(slicesOf(line, { min, max, columnMs: 0 }), min, max)
    }));
  });

  /** The x window that shows every open graph from its start to its end. */
  const xWindow = computed(() => {
    const origin = originMs();
    if (origin === undefined) return undefined;
    const spans = graphs().map(({ graph, nudgeMs }) => {
      const { startMs, endMs } = savedSpan(graph);
      return { min: origin + nudgeMs, max: origin + nudgeMs + Math.max(endMs - startMs, 1) };
    });
    return { origin, min: Math.min(...spans.map(({ min }) => min)), max: Math.max(...spans.map(({ max }) => max)) };
  });

  /** Each line's saved point nearest the pointer, by line id: the nearest of those held, which is within its pixel. */
  const readout = computed((): ReadonlyMap<number, GraphData> => {
    heldVersion();
    const at = hoveredMs();
    const now = view();
    const points = new Map<number, GraphData>();
    if (at === undefined || !now) return points;
    const { columnMs } = seenBy(now, 0);
    for (const { line, shiftMs } of shown()) {
      const time = at - shiftMs;
      const reach = HOVER_SNAP_PX * columnMs;
      if (time < line.startMs - reach || time > line.endMs + reach) continue;
      const nearest = nearestPoint(slicesOf(line, { min: time, max: time, columnMs }), time);
      if (nearest) points.set(line.id, nearest);
    }
    return points;
  });

  /** How much of the lines shown the browser holds, and whether that is every point the plot shows of them. */
  const detail = computed(() => {
    heldVersion();
    dropVersion();
    const now = view();
    let holding = 0;
    let everyPoint = true;
    for (const { line, shiftMs } of shown()) {
      const { overview, detail } = held.get(line.id) ?? {};
      holding += (overview?.times.length ?? 0) + (detail?.times.length ?? 0);
      if (overview && isWhole(overview)) continue;
      const near = now && detail && isWhole(detail) && covers(detail, seenBy(now, shiftMs));
      const outside = now && isOutside(line, seenBy(now, shiftMs));
      if (!near && !outside) everyPoint = false;
    }
    return { holding, saved: shown().reduce((sum, { line }) => sum + line.pointCount, 0), everyPoint };
  });

  /** What isn't held of the lines shown that a plot of `now` could show. */
  function missing(now: SavedView, columns: number): Request[] {
    const requests = new Map<string, Request>();
    const ask = (part: keyof Held, line: SavedGraphLine, from: number, to: number) => {
      const id = `${part}:${from}:${to}`;
      const request = requests.get(id) ?? { part, from, to, columnMs: (to - from) / columns, lineIds: [] };
      request.lineIds.push(line.id);
      requests.set(id, request);
    };
    for (const { line, shiftMs } of shown()) {
      const lineView = seenBy(now, shiftMs);
      const { overview, detail } = held.get(line.id) ?? {};
      const lineMs = Math.max(line.endMs - line.startMs, 1);
      if (!overview) ask('overview', line, line.startMs, line.startMs + lineMs);
      const overviewWillDo = overview
        ? covers(overview, lineView)
        : line.pointCount <= POINTS_PER_COLUMN * columns || lineMs / columns <= lineView.columnMs;
      if (overviewWillDo || covers(detail, lineView) || isOutside(line, lineView)) continue;
      const { from, to } = roomyWindow(line, detail, lineView, columns);
      ask('detail', line, from, to);
    }
    return [...requests.values()];
  }

  /** Fetches what is missing for the latest view, one request at a time, until nothing is. */
  async function load(): Promise<void> {
    const now = view();
    if (fetching || !now) return;
    clearTimeout(due);
    const columns = Math.max(1, Math.ceil(now.width / COLUMN_STEP)) * COLUMN_STEP;
    const requests = missing(now, columns);
    loading.set(requests.length > 0);
    if (requests.length === 0) {
      problem.set(undefined);
      dropUnused(now);
      return;
    }
    const early = askedAt + SPACING_MS - performance.now();
    if (early > 0) {
      due = setTimeout(() => void load(), early);
      return;
    }
    askedAt = performance.now();
    fetching = true;
    try {
      const response = await source.fetchView(columns, requests);
      if (!response.ok) throw new Error(await response.text());
      keep(requests, await response.arrayBuffer());
      problem.set(undefined);
    } catch (error) {
      // A failed fetch() is a TypeError whose message differs by browser
      problem.set(error instanceof TypeError ? 'No connection to the server' : (error as Error).message);
      due = setTimeout(() => void load(), RETRY_MS);
      loading.set(false);
    }
    fetching = false;
    // The view may have moved on meanwhile, and what was asked for may be gone
    if (problem() === undefined) await load();
  }

  function keep(requests: Request[], body: ArrayBuffer): void {
    const wanted = new Set(shown().map(({ line }) => line.id));
    const gone = new Set<number>();
    const answers = readView(body);
    for (const { part, from, to, columnMs, lineIds } of requests) {
      for (const id of lineIds) {
        const answer = answers.shift()!;
        // A line that is on the server always answers with a point
        if (answer.times.length === 0) gone.add(id);
        // The overview holds all there is, so it reaches any view
        const reach = part === 'overview' ? { from: -Infinity, to: Infinity } : { from, to };
        if (wanted.has(id)) held.set(id, { ...held.get(id), [part]: { ...answer, ...reach, columnMs } });
      }
    }
    heldVersion.update((version) => version + 1);
    for (const { graph } of graphs().filter(({ graph }) => graph.lines.some(({ id }) => gone.has(id)))) {
      close(graph.id);
      source.onGone(graph);
    }
  }

  /** Lets go of what the plot no longer needs. */
  function dropUnused(now: SavedView): void {
    const inUse = new Map(shown().map(({ line, shiftMs }) => [line.id, shiftMs]));
    for (const [id, { overview, detail }] of held) {
      const shiftMs = inUse.get(id);
      if (shiftMs === undefined) held.delete(id);
      else if (detail && covers(overview, seenBy(now, shiftMs))) held.set(id, { overview });
    }
    dropVersion.update((version) => version + 1);
  }

  function open(graph: SavedGraph): void {
    if (isOpen(graph.id)) return;
    const taken = new Set(graphs().map(({ color }) => color));
    const color = GRAPH_COLORS.find((c) => !taken.has(c)) ?? GRAPH_COLORS[graphs().length % GRAPH_COLORS.length];
    graphs.update((all) => [...all, { graph, color, nudgeMs: 0 }]);
  }

  function close(graphId: number): void {
    const closed = graphs().find(({ graph }) => graph.id === graphId);
    closed?.graph.lines.forEach(({ id }) => held.delete(id));
    graphs.update((all) => all.filter((each) => each !== closed));
    if (graphs().length > 0) return;
    hidden.set(new Set());
    lineUpTime.set(undefined);
    hoveredMs.set(undefined);
    colorChoice.set(undefined);
  }

  const isOpen = (graphId: number) => graphs().some(({ graph }) => graph.id === graphId);

  return {
    graphs: graphs.asReadonly(),
    topics,
    lines,
    xWindow,
    readout,
    detail,
    colorBy,
    loading: loading.asReadonly(),
    /** Why the latest view's detail couldn't be fetched; it is asked for again every few seconds. */
    problem: problem.asReadonly(),
    isOpen,
    open,
    close,
    closeAll: (): void => graphs().forEach(({ graph }) => close(graph.id)),
    setColorBy: colorChoice.set,
    /** Draws a graph `ms` later than lined up with the others; its points keep their times. */
    nudge: (graphId: number, ms: number): void =>
      graphs.update((all) => all.map((each) => (each.graph.id === graphId ? { ...each, nudgeMs: ms } : each))),
    /** Lines the graphs' starts up at a time on the live axis, or by default at the first one's own start. */
    lineUpAt: lineUpTime.set,
    toggleTopic: (key: string): void =>
      hidden.update((keys) => new Set(keys.has(key) ? [...keys].filter((each) => each !== key) : [...keys, key])),
    showTopics: (all: boolean): void => hidden.set(new Set(all ? [] : topics().map(({ key }) => key))),
    /** Says what the plot now shows, which fetches what isn't held of it. */
    look: (now: SavedView): void => {
      view.set(now);
      void load();
    },
    hover: hoveredMs.set,
    destroy: (): void => {
      clearTimeout(due);
      view.set(undefined);
    }
  };
}

export type SavedOverlay = ReturnType<typeof createSavedOverlay>;

const isOutside = ({ startMs, endMs }: SavedGraphLine, { min, max }: LineView) => max < startMs || min > endMs;

/**
 * The window to fetch in detail for a view. Close in, where even three windows' worth of points is fewer than one
 * thinned window's, a window either side comes along, so panning or zooming back a little needs no fetch.
 */
function roomyWindow(line: SavedGraphLine, detail: Stretch | undefined, { min, max }: LineView, columns: number) {
  const span = max - min;
  // How dense the points are here, by the closest look at them so far
  const looked = detail && detail.from <= min && detail.to >= max;
  const perMs = looked ? detail.saved / (detail.to - detail.from) : line.pointCount / Math.max(line.endMs - line.startMs, 1);
  const roomy = perMs * 3 * span < POINTS_PER_COLUMN * columns;
  return roomy ? { from: min - span, to: max + span } : { from: min, to: max };
}
