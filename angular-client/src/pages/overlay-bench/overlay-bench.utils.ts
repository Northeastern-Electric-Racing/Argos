import { SavedGraph } from 'src/pages/graph-page/graph/saved-chart.utils';

/** The graph-overlay spikes' shared synthetic load (#1090-#1093): 10 topics at 100 Hz, over a 20-minute saved graph. */
export const BENCH_TOPICS = 10;
export const BENCH_PERIOD_MS = 10;
export const SAVED_DURATION_MS = 20 * 60 * 1000;
/** The saved graph samples the same curves 1 s later, so its lines differ from the live ones. */
const SAVED_SHIFT_MS = 1000;

export const benchTopic = (i: number) => `Bench/T${i}`;

/** Topic i's value at time t (ms). */
export function benchValue(i: number, t: number): number {
  return 20 * i + 10 * Math.sin((2 * Math.PI * t) / ((5 + i) * 1000)) + 2 * Math.sin((2 * Math.PI * t) / 137);
}

/** The saved graphs' names, as a team might save them. */
const RUN_NAMES = [
  'Run 12, baseline',
  'Run 14, soft springs',
  'Run 15, stiff springs',
  'Run 18, low wing',
  'Run 21, new tires'
];

/** What the saved graphs and the live lines plot: saved Run `run`'s value of topic i at time `t`, and the live one. */
export type BenchData = {
  durationMs: number;
  saved(run: number, i: number, t: number, start: number): number;
  live(i: number, t: number, start: number): number;
};

/**
 * The load the graph-overlay spikes share: 20 minutes of fast, dense waves. The first Run is the one they all draw;
 * each later one swings a little wider and later than the one before it.
 */
export const DENSE_DATA: BenchData = {
  durationMs: SAVED_DURATION_MS,
  saved: (run, i, t) => 20 * i + (1 + run * 0.15) * (benchValue(i, t + SAVED_SHIFT_MS - run * 700) - 20 * i),
  live: benchValue
};

/**
 * Something like what a team compares: three minutes of laps, a speed (even topics) and a slowly rising temperature
 * (odd ones), close from Run to Run as after a setup change. The live Run is between the third and the fourth.
 */
export const LAPS_DATA: BenchData = {
  durationMs: 3 * 60 * 1000,
  saved: (run, i, t, start) => lapValue(run, i, (t - start) / 1000),
  live: (i, t, start) => lapValue(2.6, i, (t - start) / 1000)
};

/** Topic i's value `s` seconds into Run `run`, which is a little faster and hotter than the Run before it. */
function lapValue(run: number, i: number, s: number): number {
  const base = 80 * Math.floor(i / 2);
  const lap = (2 * Math.PI * s * (1 + 0.012 * run)) / 45;
  if (i % 2) return base + 12 + (14 + 2 * run) * (1 - Math.exp(-s / (90 - 6 * run))) + 0.8 * Math.sin(lap - 1);
  const corners = 14 * Math.sin(lap) + 7 * Math.sin(2 * lap + 0.6 + 0.12 * run) + 3 * Math.sin(5 * lap);
  return base + 58 + 1.6 * run + corners + 0.15 * Math.sin(23 * s);
}

/** Saved graph `run`: `topics` topics for as long as the data lasts, at 100 Hz, its first sample at `start`. */
export function buildSavedGraph(start: number, run = 0, topics = BENCH_TOPICS, data = DENSE_DATA): SavedGraph {
  const count = data.durationMs / BENCH_PERIOD_MS;
  const series = Array.from({ length: topics }, (_, i) => {
    const times = new Float64Array(count);
    const values = new Float64Array(count);
    for (let k = 0; k < count; k++) {
      times[k] = start + k * BENCH_PERIOD_MS;
      values[k] = data.saved(run, i, times[k], start);
    }
    // Keyed as the graph keys a single-value topic's live series
    return { key: `${benchTopic(i)} 0`, times, values };
  });
  return { id: String(run), name: RUN_NAMES[run] ?? `Run ${run + 20}`, series };
}

/** The sample times due from `next` up to `now`, every BENCH_PERIOD_MS, so a late timer catches up. */
export function dueTimes(next: number, now: number): number[] {
  const times: number[] = [];
  for (let t = next; t <= now; t += BENCH_PERIOD_MS) times.push(t);
  return times;
}

/** What two charts' alignment is read from: as a Chart.js chart has them. */
type ChartView = {
  chartArea: { left: number; top: number; right: number; bottom: number };
  canvas: { width: number; height: number };
  scales: Record<string, { min: number; max: number; getPixelForValue(value: number): number }>;
};

/**
 * How far out of line a saved chart is with the live chart over it: the largest gap between their plot areas, their
 * canvases' sizes, or the pixels they draw the live axes' ends and middle at, on each of the saved chart's scales.
 */
export function misalignmentPx(saved: ChartView, live: ChartView): number {
  const gaps: number[] = [saved.canvas.width - live.canvas.width, saved.canvas.height - live.canvas.height];
  for (const side of ['left', 'top', 'right', 'bottom'] as const) gaps.push(saved.chartArea[side] - live.chartArea[side]);
  for (const [id, scale] of Object.entries(saved.scales)) {
    const liveScale = live.scales[id];
    if (!liveScale) return Infinity;
    for (const value of [liveScale.min, (liveScale.min + liveScale.max) / 2, liveScale.max]) {
      gaps.push(scale.getPixelForValue(value) - liveScale.getPixelForValue(value));
    }
  }
  return Math.max(...gaps.map(Math.abs));
}
