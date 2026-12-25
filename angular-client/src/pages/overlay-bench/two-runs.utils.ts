import { SavedSeries } from 'src/pages/graph-page/graph/saved-chart.utils';

/**
 * Two synthetic Runs that don't line up (#1136), for the overlay-bench page: a saved graph that starts where live
 * plotting starts, and a live car that launches `gapMs` later (or earlier) than the saved one did.
 *   clean  the same drive again, but for noise, so one offset lines up everything
 *   messy  a worse match: the saved car makes a false start, launches gently and drives 6% slower, and its data is at
 *          20 Hz with noise, jitter, spikes, stretches lost and another topic; only the moment of launch can be lined up
 */
export type RunsCase = 'clean' | 'messy';

export type TwoRuns = {
  topics: string[];
  saved: SavedSeries[];
  /** Topic i's live value at a time (epoch ms). */
  live: (topic: number, t: number) => number;
  /** The offset that lines up the two launches: the answer, only for scoring a benchmark. */
  gapMs: number;
};

export const RUN_DURATION_MS = 2 * 60 * 1000;
/** How much live data is plotted as the page opens, so that both launches can be seen at once. */
export const BACKFILL_MS = 45_000;
const SAVED_LAUNCH_MS = 20_000;

const TOPICS = ['VCU/CarState/speed', 'BMS/Pack/Current', 'DTI/Temps/Motor_Temp'];
const SAVED_ONLY_TOPIC = 'DTI/Temps/Controller_Temp';

/** Mulberry32: a repeatable random number in [0, 1) at each call. */
function random(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** Repeatable noise in [-1, 1) for a time, so a sample reads the same whenever it is asked for. */
const noiseAt = (t: number, seed: number) => 2 * random(Math.round(t) * 31 + seed)() - 1;

/** How much of its pace the car has `s` seconds after launch: flat out from the first moment, or eased up to it. */
const hardLaunch = (s: number) => 1 - Math.exp(-s / 1.4);
const gentleLaunch = (s: number) => 1 - Math.exp(-((s / 2) ** 2));

/** The car's values `s` seconds after its launch, in TOPICS' order: it launches, then drives corners and straights. */
function drive(launch: (s: number) => number): ((s: number) => number)[] {
  const speed = (s: number) => {
    if (s <= 0) return 0;
    const laps = 46 + 13 * Math.sin((2 * Math.PI * s) / 13.7) + 6 * Math.sin((2 * Math.PI * s) / 5.3 + 1);
    return laps * launch(s);
  };
  return [
    speed,
    // Current follows the speed and how fast it rises: high at launch, negative when braking
    (s) => 4 + 0.6 * speed(s) + 20 * (speed(s + 0.1) - speed(s - 0.1)),
    (s) => 31 + 30 * (1 - Math.exp(-Math.max(0, s) / 70))
  ];
}

/** The saved car's false start in a messy pair: a short roll about 7 s before the launch. */
const falseStart = (s: number) => (s > -8 && s < -5.5 ? 12 * Math.sin((Math.PI * (s + 8)) / 2.5) : 0);

export function buildTwoRuns(runsCase: RunsCase, seed: number, start: number): TwoRuns {
  const messy = runsCase === 'messy';
  // Odd seeds launch later than the saved Run did, even ones earlier, by 3 to 17 s
  const gapMs = Math.round((seed % 2 === 0 ? -1 : 1) * (3_000 + 14_000 * random(seed)()));

  const liveCar = drive(hardLaunch);
  const live = (topic: number, t: number) =>
    liveCar[topic]((t - start - SAVED_LAUNCH_MS - gapMs) / 1000) + 0.1 * noiseAt(t - start, seed + topic);

  const savedCar = drive(messy ? gentleLaunch : hardLaunch);
  const pace = messy ? 1 / 1.06 : 1;
  const savedValue = (topic: number, t: number) => {
    const s = (t - SAVED_LAUNCH_MS) / 1000;
    const spike = messy && noiseAt(t, seed + 50) > 0.996 ? 35 : 0;
    const roll = messy && topic === 0 ? falseStart(s) : 0;
    return savedCar[topic](s * pace) + roll + spike + (messy ? 2.5 : 0.1) * noiseAt(t, seed + 100 + topic);
  };
  const periodMs = messy ? 50 : 10;
  const jitterMs = messy ? 20 : 0;
  // Two stretches the saved Run lost, well after its launch
  const lost = messy ? [SAVED_LAUNCH_MS + 9_000, SAVED_LAUNCH_MS + 52_000] : [];

  const buildSeries = (key: string, topic: number): SavedSeries => {
    const times: number[] = [];
    for (let t = 0; t < RUN_DURATION_MS; t += periodMs) {
      if (lost.some((from) => t >= from && t < from + 3_000)) continue;
      times.push(t === 0 ? 0 : Math.round(t + jitterMs * noiseAt(t, seed + topic)));
    }
    return {
      key: `${key} 0`,
      times: Float64Array.from(times, (t) => start + t),
      values: Float64Array.from(times, (t) => savedValue(topic, t))
    };
  };
  const saved = messy
    ? [buildSeries(TOPICS[0], 0), buildSeries(TOPICS[1], 1), buildSeries(SAVED_ONLY_TOPIC, 2)]
    : TOPICS.map(buildSeries);
  return { topics: TOPICS, saved, live, gapMs };
}
