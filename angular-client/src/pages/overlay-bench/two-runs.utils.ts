import { SavedSeries } from 'src/pages/graph-page/graph/saved-chart.utils';
import { GraphData } from 'src/utils/types.utils';

/**
 * Two synthetic Runs that don't line up, for the graph-alignment spikes: the driver launches at another moment in each.
 *   clean        a steady hand and little noise
 *   messy        three launches, noise, one-sample glitches to full scale, uneven sample times, gaps in the data, live
 *                samples arriving out of order, and a live car 10% slower off the line
 *   false-start  clean, but the live driver blips the pedal four seconds before the launch
 */
export type RunsKind = 'clean' | 'messy' | 'false-start';
export const RUNS_KINDS: readonly string[] = ['clean', 'messy', 'false-start'] satisfies RunsKind[];

export const SAVED_RUN_MS = 45_000;
/** The saved Run was recorded this long before the live one. */
const RECORDED_AGO_MS = 26 * 3_600_000;

export const RUN_TOPICS = [
  { name: 'Pedals/Accel', periodMs: 10 },
  { name: 'Motor/Torque', periodMs: 10 },
  { name: 'CarState/Speed', periodMs: 50 },
  { name: 'Pack/Current', periodMs: 100 }
];

/** How long the pedal takes to go down or up, and how long it is held, at pace 1 (ms). */
const PRESS_MS = 200;
const HOLD_MS = 4_000;

/** A repeatable number in [0, 1) for the given integers. */
function random(...seeds: number[]): number {
  let h = 0x9e3779b9;
  for (const seed of seeds) {
    h = Math.imul(h ^ seed, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
  }
  return (h >>> 0) / 2 ** 32;
}

const clamp = (value: number) => Math.min(1, Math.max(0, value));
/** The pedal (0 to 1) `t` ms after it starts down, held for `holdMs`. */
const press = (t: number, holdMs: number) => clamp(t / PRESS_MS) - clamp((t - holdMs) / PRESS_MS);

/** What a topic reads `t` ms after a launch, all on a 0 to 100 scale; `pace` is how hard the car pulls. */
function launchValue(topic: number, t: number, pace: number): number {
  if (t <= 0) return 0;
  const speedAt = (at: number) => 75 * pace * (1 - Math.exp(-at / 1_800));
  const speed = t < HOLD_MS ? speedAt(t) : speedAt(HOLD_MS) * Math.exp(-(t - HOLD_MS) / 2_200);
  const torque = 85 * pace * press(t - 60, HOLD_MS) * (1 - 0.3 * clamp(t / HOLD_MS));
  return [100 * press(t, HOLD_MS), torque, speed, (0.3 + speed / 100) * torque][topic];
}

type Run = { start: number; launches: number[]; blips: number[]; pace: number; messy: boolean; seed: number };

function valueAt({ launches, blips, pace }: Run, topic: number, t: number): number {
  const drive = launches.reduce((sum, launch) => sum + launchValue(topic, t - launch, pace), 0);
  const blip = topic < 2 ? blips.reduce((sum, at) => sum + 80 * press(t - at, 400), 0) : 0;
  return Math.max(drive, blip);
}

/** The topic's `k`th sample and when it arrives, or none where the data has a gap. */
function sampleAt(run: Run, topic: number, k: number): { point: GraphData; arrives: number } | undefined {
  const { start, messy, seed } = run;
  const { periodMs } = RUN_TOPICS[topic];
  // Each topic runs on its own clock, so the two Runs' samples fall at different points of the same curve
  const jitter = messy ? 0.4 * (random(seed, topic, k, 1) - 0.5) : 0;
  const t = Math.round((k + random(seed, topic) + jitter) * periodMs);
  // A gap of 300 ms in one second out of three
  const second = Math.floor(t / 1_000);
  const gapAt = second * 1_000 + 700 * random(seed, second, 2);
  if (messy && random(seed, second, 3) < 1 / 3 && t >= gapAt && t < gapAt + 300) return undefined;
  const glitch = messy && random(seed, topic, k, 4) < 0.005;
  const noise = (messy ? 6 : 0.5) * (random(seed, topic, k, 5) - 0.5);
  const lateMs = messy && random(seed, topic, k, 8) < 0.05 ? Math.round(1.5 * periodMs) : 0;
  return { point: { x: start + t, y: glitch ? 100 : valueAt(run, topic, t) + noise }, arrives: start + t + lateMs };
}

/** The topic's samples that arrive in [from, to) (epoch ms), in the order they do. */
function samplesOf(run: Run, topic: number, from: number, to: number): GraphData[] {
  const { periodMs } = RUN_TOPICS[topic];
  const samples: NonNullable<ReturnType<typeof sampleAt>>[] = [];
  // A sample is at most a period early, or two and a half late
  for (let k = Math.max(0, Math.floor((from - run.start) / periodMs) - 4); run.start + (k - 1) * periodMs < to; k++) {
    const sample = sampleAt(run, topic, k);
    if (sample && sample.arrives >= from && sample.arrives < to) samples.push(sample);
  }
  return samples.sort((a, b) => a.arrives - b.arrives).map(({ point }) => point);
}

/** A saved Run and a live one. `launches` are when they really launched (epoch ms, in each Run's own times). */
export type TwoRuns = {
  savedGraph: SavedSeries[];
  liveSamples(topic: number, from: number, to: number): GraphData[];
  launches: { saved: number[]; live: number[] };
};

export function buildTwoRuns(options: {
  kind: RunsKind;
  seed: number;
  liveStart: number;
  /** When the live car launches, after live plotting started (ms). */
  liveLaunchMs: number;
}): TwoRuns {
  const { kind, seed, liveStart, liveLaunchMs } = options;
  const messy = kind === 'messy';
  const repeats = messy ? [0, 13_000, 26_000] : [0];
  const savedLaunchMs = Math.round(4_000 + 6_000 * random(seed, 6));
  const run = (start: number, launchMs: number, own: Partial<Run>): Run => ({
    start,
    launches: repeats.map((after) => launchMs + after),
    blips: [],
    pace: 1,
    messy,
    seed,
    ...own
  });
  const saved = run(liveStart - RECORDED_AGO_MS - Math.round(3_600_000 * random(seed, 7)), savedLaunchMs, {
    seed: 2 * seed
  });
  const live = run(liveStart, liveLaunchMs, {
    seed: 2 * seed + 1,
    pace: messy ? 0.9 : 1,
    blips: kind === 'false-start' ? [liveLaunchMs - 4_000] : []
  });
  const launchTimes = ({ start, launches }: Run) => launches.map((launch) => start + launch);
  return {
    savedGraph: RUN_TOPICS.map(({ name }, topic) => {
      const samples = samplesOf(saved, topic, saved.start, saved.start + SAVED_RUN_MS).sort((a, b) => a.x - b.x);
      return {
        key: `${name} 0`,
        times: Float64Array.from(samples, ({ x }) => x),
        values: Float64Array.from(samples, ({ y }) => y)
      };
    }),
    liveSamples: (topic, from, to) => samplesOf(live, topic, from, to),
    launches: { saved: launchTimes(saved), live: launchTimes(live) }
  };
}
