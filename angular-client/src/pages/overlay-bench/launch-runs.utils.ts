import { SavedSeries } from 'src/pages/graph-page/graph/saved-chart.utils';
import { BENCH_PERIOD_MS } from './overlay-bench.utils';

/** A synthetic Run with a launch in it, by the ms since plotting (or, for a saved Run, recording) started. */
type LaunchRun = {
  /** When the car launches. */
  launchMs: number;
  /** How fast the drive goes by: a Run at 0.94 falls 6% further behind one at 1 all the way round. */
  pace: number;
  /** Noise on every topic, as a share of its range. */
  noise: number;
  /** When the car creeps forward and stops again, before the launch proper. */
  falseStartMs?: number;
  /** A stretch with no samples. */
  dropout?: { from: number; to: number };
};

/** A saved Run and the live one plotted over it, which launch at different moments. */
export type LaunchPair = { saved: LaunchRun; live: LaunchRun };

/**
 * launch: the same drive twice, clean, the live car away 6.33 s later. messy: the live car away 9.81 s earlier after a
 * false start, at a slower pace, both noisy, and the saved Run without samples through most of its launch.
 */
export const LAUNCH_RUNS: Record<string, LaunchPair> = {
  launch: {
    saved: { launchMs: 8_040, pace: 1, noise: 0.01 },
    live: { launchMs: 14_370, pace: 1, noise: 0.01 }
  },
  messy: {
    saved: { launchMs: 19_270, pace: 1, noise: 0.07, dropout: { from: 19_700, to: 20_900 } },
    live: { launchMs: 9_460, pace: 0.94, noise: 0.09, falseStartMs: 3_200 }
  }
};

export const launchPairOf = (name: string | null): LaunchPair | undefined =>
  name !== null && Object.hasOwn(LAUNCH_RUNS, name) ? LAUNCH_RUNS[name] : undefined;

/** How far the saved Run has to be slid for the two launches to line up. */
export const runOffsetMs = ({ saved, live }: LaunchPair): number => live.launchMs - saved.launchMs;

/** A hump of height 1 from 0 to `width`, and 0 outside it. */
const hump = (u: number, width: number) => (u > 0 && u < width ? Math.sin((Math.PI * u) / width) ** 2 : 0);
/** How far through its lap's corner the car is braking: every 11 s, for 3 s. */
const corner = (u: number) => (u > 0 ? hump((u % 11_000) - 7_000, 3_000) : 0);

/** The car `u` ms after its launch, each 0 to 1. */
const speed = (u: number) => (u > 0 ? (1 - Math.exp(-u / 1_600)) * (1 - 0.55 * corner(u - 500)) : 0);
const current = (u: number) => (u > 0 ? 0.25 + 0.75 * Math.exp(-u / 1_800) - 0.2 * corner(u) : 0);
const brake = (u: number) => (u > 0 ? 0.8 * corner(u) : 0.45);
const heat = (u: number) => (u > 0 ? 1 - Math.exp(-u / 90_000) : 0);

/** Ten topics, as the benchmark's own load has, each in its own 20-unit band. */
const TOPICS: Record<string, (u: number) => number> = {
  'Bench/Speed': speed,
  'Bench/DC_Current': current,
  'Bench/Pack_Voltage': (u) => 1 - 0.6 * current(u),
  'Bench/Brake': brake,
  'Bench/Motor_Temp': heat,
  'Bench/RPM': (u) => speed(u) * (0.75 + 0.25 * Math.cos(u / 700)),
  'Bench/Torque': (u) => current(u - 60),
  'Bench/Wheel_FL': (u) => speed(u + 40),
  'Bench/Wheel_FR': (u) => speed(u - 40) * 0.96,
  'Bench/Inverter_Temp': (u) => heat(u * 1.4)
};
export const LAUNCH_TOPICS = Object.keys(TOPICS);
const SHAPES = Object.values(TOPICS);

/** Noise in -0.5..0.5 that is always the same for a topic and time. */
function noiseAt(i: number, t: number): number {
  const x = Math.sin(t * 12.9898 + i * 78.233) * 43758.5453;
  return x - Math.floor(x) - 0.5;
}

/** Topic i's value `t` ms into a Run, or undefined where the Run has no sample. */
export function launchValue(i: number, t: number, run: LaunchRun): number | undefined {
  if (run.dropout && t >= run.dropout.from && t < run.dropout.to) return undefined;
  const falseStart = run.falseStartMs === undefined ? 0 : 0.3 * hump(t - run.falseStartMs, 1_400);
  const rest = SHAPES[i](0);
  const shape = SHAPES[i]((t - run.launchMs) * run.pace) + falseStart * (SHAPES[i](1_000) - rest);
  return 20 * i + 16 * (shape + run.noise * noiseAt(i, t));
}

/** A saved Run's graph, its first sample at `start`, every BENCH_PERIOD_MS for `durationMs`. */
export function buildSavedRun(start: number, run: LaunchRun, durationMs: number): SavedSeries[] {
  return LAUNCH_TOPICS.map((topic, i) => {
    const times: number[] = [];
    const values: number[] = [];
    for (let t = 0; t < durationMs; t += BENCH_PERIOD_MS) {
      const value = launchValue(i, t, run);
      if (value === undefined) continue;
      times.push(start + t);
      values.push(value);
    }
    return { key: `${topic} 0`, times: Float64Array.from(times), values: Float64Array.from(values) };
  });
}
