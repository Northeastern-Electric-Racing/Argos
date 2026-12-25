import { SavedSeries } from 'src/pages/graph-page/graph/saved-chart.utils';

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

/** The saved graph: every topic over SAVED_DURATION_MS at 100 Hz, its first sample at `start`. */
export function buildSavedGraph(start: number): SavedSeries[] {
  const count = SAVED_DURATION_MS / BENCH_PERIOD_MS;
  return Array.from({ length: BENCH_TOPICS }, (_, i) => {
    const times = new Float64Array(count);
    const values = new Float64Array(count);
    for (let k = 0; k < count; k++) {
      times[k] = start + k * BENCH_PERIOD_MS;
      values[k] = benchValue(i, times[k] + SAVED_SHIFT_MS);
    }
    // Keyed as the graph keys a single-value topic's live series
    return { key: `${benchTopic(i)} 0`, times, values };
  });
}

/** The uneven bench's saved graph is short, so single samples are visible. */
export const UNEVEN_DURATION_MS = 2 * 60 * 1000;

/**
 * A topic of the uneven bench (`?uneven=1`): its curve over the ms since the start, and how often each graph samples it
 * (never, without a period), with or without the 3 s in every 10 that a dropout loses.
 */
type UnevenTopic = {
  label: string;
  curve: (t: number) => number;
  livePeriodMs?: number;
  savedPeriodMs?: number;
  liveGaps?: boolean;
  savedGaps?: boolean;
};

const swing = (i: number) => (t: number) => 20 * i + 10 * Math.sin((2 * Math.PI * t) / ((5 + i) * 1000));

/** Topics as uneven as a car's: other rates in each graph, dropouts in either, and topics only one of them has. */
export const UNEVEN_TOPICS: UnevenTopic[] = [
  { label: 'Bench/Fast', curve: (t) => benchValue(0, t), livePeriodMs: 10, savedPeriodMs: 10 },
  { label: 'Bench/Half', curve: (t) => benchValue(1, t), livePeriodMs: 10, savedPeriodMs: 20 },
  { label: 'Bench/Tenth', curve: swing(2), livePeriodMs: 20, savedPeriodMs: 100 },
  { label: 'Bench/Slow', curve: swing(3), livePeriodMs: 100, savedPeriodMs: 500 },
  // Saved too slowly for its 137 ms ripple, which no reading between its samples can show
  { label: 'Bench/Undersampled', curve: (t) => benchValue(4, t), livePeriodMs: 10, savedPeriodMs: 1000 },
  { label: 'Bench/Slowest', curve: swing(5), livePeriodMs: 1000, savedPeriodMs: 1000 },
  { label: 'Bench/SavedGaps', curve: swing(6), livePeriodMs: 10, savedPeriodMs: 10, savedGaps: true },
  { label: 'Bench/LiveGaps', curve: swing(7), livePeriodMs: 10, savedPeriodMs: 100, liveGaps: true },
  { label: 'Bench/LiveOnly', curve: swing(8), livePeriodMs: 10 },
  // Steps between whole-number states
  { label: 'Bench/State', curve: (t) => 180 + 5 * (Math.floor(t / 3000) % 3), livePeriodMs: 10, savedPeriodMs: 100 },
  { label: 'Bench/SavedOnly', curve: swing(10), savedPeriodMs: 100 }
];

const inDropout = (t: number) => t % 10_000 >= 6_500 && t % 10_000 < 9_500;
/** Two decimals, as telemetry comes, rather than a double's every digit. */
const measured = (value: number) => Math.round(value * 100) / 100;

/** The live value of a topic `t` ms (a multiple of BENCH_PERIOD_MS) after the start, or undefined when none is due. */
export function unevenSample({ curve, livePeriodMs, liveGaps }: UnevenTopic, t: number): number | undefined {
  if (!livePeriodMs || t % livePeriodMs !== 0 || (liveGaps && inDropout(t))) return undefined;
  return measured(curve(t));
}

/** The curve a saved topic of the uneven bench was sampled from, `t` ms after the start: what its samples miss, too. */
export function unevenSavedCurve(key: string, t: number): number {
  return UNEVEN_TOPICS.find(({ label }) => key === `${label} 0`)!.curve(t + SAVED_SHIFT_MS);
}

/** The uneven bench's saved graph: the same curves 1 s later, each topic on its own clock. */
export function buildUnevenGraph(start: number): SavedSeries[] {
  return UNEVEN_TOPICS.flatMap(({ label, savedPeriodMs, savedGaps }) => {
    if (!savedPeriodMs) return [];
    const times: number[] = [];
    for (let t = 3; t <= UNEVEN_DURATION_MS; t += savedPeriodMs) if (!savedGaps || !inDropout(t)) times.push(t);
    return [
      {
        key: `${label} 0`,
        times: Float64Array.from(times, (t) => start + t),
        values: Float64Array.from(times, (t) => measured(unevenSavedCurve(`${label} 0`, t)))
      }
    ];
  });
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
