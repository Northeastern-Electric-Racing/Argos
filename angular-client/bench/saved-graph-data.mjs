// The saved graphs saved-graphs-bench.mjs stores and measures: 20-minute Runs of ten topics at about 100 Hz, 1.2M points
// each, noisy as sensors are, a day apart. The same number always gives the same graph, so what comes back can be
// checked against what was saved.

export const GRAPH_MS = 20 * 60 * 1000;
export const LINE_POINTS = GRAPH_MS / 10;
const FIRST_START_MS = Date.UTC(2026, 10, 2, 15, 4, 11, 137);
const DAY_MS = 24 * 60 * 60 * 1000;

/** Repeatable noise in 0..1 (mulberry32). */
function noiseFrom(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

const round = (decimals) => (value) => Number(value.toFixed(decimals));
/** An f32 as Argos has it: sent as its shortest decimal, which JavaScript reads as an f64. */
function float(value) {
  const single = Math.fround(value);
  for (let digits = 6; ; digits++) {
    const shortest = Number(single.toPrecision(digits));
    if (Math.fround(shortest) === single) return shortest;
  }
}

/**
 * Each topic's value from how the car is driving: `s` seconds in, `pace` its speed from 0 to 1, `push` the pedal from
 * -1 to 1, `run` 0..1 apart for each Run, and `n` noise about 0. Four topics are to 0.1 and three to 0.01, as CAN
 * signals are scaled, and three are raw floats, to all their digits.
 */
const TOPICS = [
  ['MPU/State/Speed', 'mph', round(2), ({ pace, run, n }) => pace * (62 + 6 * run) + 0.8 * n],
  ['DTI/Power/AC_Current', 'A', round(1), ({ push, run, n }) => 180 * push * (0.9 + 0.2 * run) + 9 * n],
  [
    'DTI/Temps/Motor_Temperature',
    'C',
    round(1),
    ({ s, run, n }) => 28 + (48 + 12 * run) * (1 - Math.exp(-s / 420)) + 0.4 * n
  ],
  [
    'DTI/Temps/Controller_Temperature',
    'C',
    round(1),
    ({ s, run, n }) => 26 + (30 + 8 * run) * (1 - Math.exp(-s / 300)) + 0.3 * n
  ],
  [
    'BMS/Pack/Voltage',
    'V',
    round(1),
    ({ s, push, run, n }) => 398 - s / 40 - 14 * Math.max(push, 0) * (1 + run / 4) + 0.6 * n
  ],
  ['BMS/Pack/Current', 'A', float, ({ push, run, n }) => 120 * push * (0.9 + 0.2 * run) + 4 * n],
  ['MPU/Pedals/Accelerator', '%', round(2), ({ push, n }) => Math.min(100, Math.max(0, 100 * push + n))],
  ['MPU/Pedals/Brake_Pressure', 'psi', round(2), ({ push, n }) => Math.max(0, -420 * push + 5 * n)],
  ['TPU/IMU/Accel_X', 'g', float, ({ push, n }) => 1.1 * push + 0.12 * n],
  ['TPU/IMU/Accel_Y', 'g', float, ({ s, pace, n }) => 1.3 * pace * Math.sin(s / 2.9) + 0.12 * n]
];

/** Graph `number` (from 1): each topic's times and values, on its own slightly unsteady clock. */
export function buildGraph(number) {
  const run = noiseFrom(number * 7919)();
  const startMs = FIRST_START_MS + (number - 1) * DAY_MS + Math.floor(run * 3_600_000);
  const lap = 68 + 6 * run;
  const series = TOPICS.map(([topic, unit, asSent, valueOf], index) => {
    const noise = noiseFrom(number * 1000 + index);
    const times = new Float64Array(LINE_POINTS);
    const values = new Float64Array(LINE_POINTS);
    for (let i = 0; i < LINE_POINTS; i++) {
      // 10 ms apart, each up to 2 ms late
      times[i] = startMs + i * 10 + Math.floor(noise() * 3);
      const s = i / 100;
      const corner = Math.sin((2 * Math.PI * s) / lap) + 0.6 * Math.sin((2 * Math.PI * s) / (lap / 4.3) + run);
      const driving = { s, run, pace: 0.62 + 0.24 * corner, push: 0.75 * Math.cos((2 * Math.PI * s) / (lap / 5.1) + run) };
      // + 0 makes a rounded -0 into the 0 JSON would send
      values[i] = asSent(valueOf({ ...driving, n: noise() + noise() - 1 })) + 0;
    }
    return { topic, unit, times, values };
  });
  return { name: `Bench ${String(number).padStart(2, '0')}`, source: `Run #${100 + number}`, series };
}

/** The graph as #861's file, which both servers take. */
export function toFile({ name, source, series }) {
  const lines = ({ times, values }) => [Array.from(times, (time, i) => [time, values[i]])];
  return JSON.stringify({
    name,
    graph: { version: 1, source, series: series.map((s) => ({ topic: s.topic, unit: s.unit, lines: lines(s) })) }
  });
}
