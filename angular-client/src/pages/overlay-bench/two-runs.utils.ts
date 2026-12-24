import { SavedSeries } from 'src/pages/graph-page/graph/saved-chart.utils';
import { BENCH_PERIOD_MS, SAVED_DURATION_MS } from './overlay-bench.utils';

/**
 * Two synthetic Runs of one car over the same course, for lining a saved graph up with live data (`?runs=`). Both are
 * plotted from the same moment, but the car launches at another time in each.
 *   clean: the same drive, each topic in its own band, a little sensor noise.
 *   messy: topics overlap; the live Run is slower and 3% behind the saved one's pace, with a throttle blip 13 s before
 *     its launch; both have more noise, dropouts, and lone bad samples.
 */
export type RunKind = 'clean' | 'messy';

export const RUN_TOPICS = [
  'Run/Speed',
  'Run/Throttle',
  'Run/Brake',
  'Run/Torque',
  'Run/Current',
  'Run/Voltage',
  'Run/Motor_Temp',
  'Run/Steering',
  'Run/Accel_X',
  'Run/Rpm'
];

export type RunPair = {
  saved: SavedSeries[];
  /** The live Run's value of topic `i`, `ms` after live plotting started; null where it was dropped. */
  liveValue: (i: number, ms: number) => number | null;
  /** How much later the saved graph must be drawn for the two launches to meet: what a user should end up at. */
  trueShiftMs: number;
};

/** Repeatable noise in [0, 1) for a seed and up to two indices. */
function hash(seed: number, a: number, b = 0): number {
  let h = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(a + 1, 0xc2b2ae35) ^ Math.imul(b + 1, 0x27d4eb2f);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 2 ** 32;
}

const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));

/** Every topic from the launch on, every BENCH_PERIOD_MS, as fractions of its range. */
function drive(): Float64Array[] {
  const dt = BENCH_PERIOD_MS / 1000;
  const count = SAVED_DURATION_MS / BENCH_PERIOD_MS;
  const out = RUN_TOPICS.map(() => new Float64Array(count));
  let [throttle, brake, steer, speed, temp] = [0, 0, 0, 0, 0.2];
  // Seconds left in a stretch of the course, and the pedals and steering held through it
  let stretch = { left: 6, throttle: 1, brake: 0, steer: 0 };
  let stretches = 0;
  for (let k = 0; k < count; k++) {
    if (stretch.left <= 0) {
      stretches++;
      const [length, turn] = [hash(7, stretches), hash(8, stretches)];
      const phase = stretches % 3;
      if (phase === 1) stretch = { left: 1 + 2 * length, throttle: 0, brake: 0.5 + 0.5 * turn, steer: 0 };
      else if (phase === 2) stretch = { left: 2 + 4 * length, throttle: 0.3, brake: 0, steer: turn < 0.5 ? -0.8 : 0.8 };
      else stretch = { left: 3 + 7 * length, throttle: 0.7 + 0.3 * turn, brake: 0, steer: 0 };
    }
    stretch.left -= dt;
    throttle += clamp(stretch.throttle - throttle, -dt / 0.15, dt / 0.15);
    brake += clamp(stretch.brake - brake, -dt / 0.1, dt / 0.1);
    steer += clamp(stretch.steer - steer, -dt / 0.5, dt / 0.5);
    const torque = throttle * (1 - 0.5 * speed);
    const accel = 0.35 * torque - 0.6 * brake * Math.min(1, speed * 10) - 0.05 * speed;
    speed = clamp(speed + accel * dt);
    const current = torque * (0.3 + 0.7 * speed);
    temp += ((0.2 + current - temp) * dt) / 60;
    const values = [speed, throttle, brake, torque, current, 1 - 0.3 * current, temp, 0.5 + steer / 2, 0.5 + accel, speed];
    values.forEach((value, i) => (out[i][k] = value));
  }
  return out;
}

/** Each topic with the car standing still before the launch, its brake held. */
const STANDING = [0, 0, 0.6, 0, 0, 1, 0.2, 0.5, 0.5, 0];

type Style = { launchMs: number; seed: number; messy: boolean; pace: number; gain: number; blip: boolean };

/** One Run: topic `i`'s value `ms` after its plotting started, or null where it was dropped. */
function run(course: Float64Array[], { launchMs, seed, messy, pace, gain, blip }: Style) {
  const noise = messy ? 0.03 : 0.004;
  return (i: number, ms: number): number | null => {
    const since = ms - launchMs;
    if (messy) {
      // Every 15 s or so, up to 1.5 s of a topic is lost
      const slot = Math.floor(ms / 15_000);
      const lostFrom = slot * 15_000 + hash(seed, i, slot) * 13_000;
      if (ms >= lostFrom && ms < lostFrom + hash(seed + 1, i, slot) * 1_500) return null;
    }
    const at = Math.min(course[i].length - 2, (since * pace) / BENCH_PERIOD_MS);
    const k = Math.floor(at);
    let value = since < 0 ? STANDING[i] : course[i][k] + (course[i][k + 1] - course[i][k]) * (at - k);
    if (blip && since > -13_000 && since < -12_000 && i < 2) value += i === 0 ? 0.04 : 0.45;
    const sample = Math.round(ms / BENCH_PERIOD_MS);
    value = value * gain + noise * (hash(seed + 2, i, sample) + hash(seed + 3, i, sample) - 1);
    // A lone bad sample about every 20 s
    if (messy && hash(seed + 4, i, sample) < 0.0005) value = hash(seed + 5, i, sample) * 1.2;
    return messy ? 100 * value : 15 + 17 * i + 14 * value;
  };
}

export function buildRunPair(kind: RunKind, seed: number, start: number): RunPair {
  const messy = kind === 'messy';
  const course = drive();
  // The live car launches 8 to 35 s before or after the saved one did
  const savedLaunchMs = Math.round(45_000 + 15_000 * hash(seed, 100));
  const trueShiftMs = Math.round((hash(seed, 101) < 0.5 ? -1 : 1) * (8_000 + 27_000 * hash(seed, 102)));
  const savedRun = run(course, { launchMs: savedLaunchMs, seed: seed * 100, messy, pace: 1, gain: 1, blip: false });
  const liveValue = run(course, {
    launchMs: savedLaunchMs + trueShiftMs,
    seed: seed * 100 + 50,
    messy,
    pace: messy ? 0.97 : 1,
    gain: messy ? 0.88 : 0.97,
    blip: messy
  });
  const saved = RUN_TOPICS.map((topic, i) => {
    const kept: [number, number][] = [];
    for (let ms = 0; ms < SAVED_DURATION_MS; ms += BENCH_PERIOD_MS) {
      const value = savedRun(i, ms);
      if (value !== null) kept.push([start + ms, value]);
    }
    // Keyed as the graph keys a single-value topic's live series
    return {
      key: `${topic} 0`,
      times: Float64Array.from(kept, ([time]) => time),
      values: Float64Array.from(kept, ([, value]) => value)
    };
  });
  return { saved, liveValue, trueShiftMs };
}
