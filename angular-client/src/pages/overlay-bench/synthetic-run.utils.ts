/** One topic of a synthetic Run: its datapoints' times (epoch ms) and values. */
export type SyntheticLine = { topic: string; unit: string; times: Float64Array; values: Float64Array };

const PERIOD_MS = 10;
export const RUN_DURATION_MS = 20 * 60 * 1000;
const FIRST_RUN_START = Date.UTC(2026, 10, 7, 18);
const RUN_SPACING_MS = 45 * 60 * 1000;

/** Repeatable random numbers in [0, 1) (mulberry32). */
export function noise(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** What the client reads for a value scylla-server stores: serde_json writes a Float4 as its shortest decimal. */
export function asSent(value: number): number {
  const float = Math.fround(value);
  for (let digits = 1; digits < 10; digits++) {
    const decimal = Number(float.toPrecision(digits));
    if (Math.fround(decimal) === float) return decimal;
  }
  return float;
}

/** What a topic's signal follows at a moment of a Run: how far through it, and the car's speed (0 to 1) there. */
type Moment = { minutes: number; pace: number; accelerating: number };

/** The car's pace around a lap: straights and corners, the same on every lap. */
const paceAt = (lap: number) =>
  0.55 + 0.25 * Math.sin(2 * Math.PI * lap) + 0.12 * Math.sin(6 * Math.PI * lap) + 0.08 * Math.sin(14 * Math.PI * lap);

/**
 * Ten topics as a car sends them: `step` is what one bit of the CAN signal is worth, so its values have few decimals;
 * without one the value is a computed float, with noise down to its last bit, which is the hardest to pack.
 */
export const SYNTHETIC_TOPICS: {
  topic: string;
  unit: string;
  step?: number;
  noise: number;
  signal: (moment: Moment) => number;
}[] = [
  { topic: 'BMS/Pack/Voltage', unit: 'V', step: 0.1, noise: 0.6, signal: (m) => 520 - 2 * m.minutes - 18 * m.pace },
  { topic: 'BMS/Pack/Current', unit: 'A', step: 0.1, noise: 4, signal: (m) => 110 * m.pace + 60 * m.accelerating },
  { topic: 'BMS/Status/Temp_Average', unit: 'C', step: 0.1, noise: 0.15, signal: (m) => 28 + 1.1 * m.minutes + m.pace },
  { topic: 'BMS/Pack/SOC', unit: '%', step: 0.01, noise: 0.02, signal: (m) => 96 - 3.1 * m.minutes },
  {
    topic: 'BMS/Cells/Volts_Low',
    unit: 'V',
    step: 0.0001,
    noise: 0.002,
    signal: (m) => 4.05 - 0.02 * m.minutes - 0.1 * m.pace
  },
  { topic: 'DTI/RPM/ERPM', unit: 'rpm', step: 1, noise: 25, signal: (m) => 5200 * m.pace },
  { topic: 'VCU/Pedals/Accelerator', unit: '%', step: 0.01, noise: 0.8, signal: (m) => 50 + 45 * m.accelerating },
  { topic: 'VCU/CarState/speed', unit: 'mph', noise: 0.3, signal: (m) => 58 * m.pace },
  { topic: 'MPU/IMU/Accel_X', unit: 'g', noise: 0.12, signal: (m) => 1.3 * m.accelerating },
  { topic: 'MPU/IMU/Gyro_Z', unit: 'dps', noise: 2, signal: (m) => 40 * (1 - m.pace) }
];

/**
 * Synthetic Run `run` (from 1): every SYNTHETIC_TOPICS topic at 100 Hz, 1.2M datapoints by default. Each topic has its
 * own clock, a millisecond or so of jitter, and noise; each Run its own start, lap time and pace. With `everyBitNoisy`
 * no topic is rounded to its `step`, the hardest Run to pack.
 */
export function syntheticRun(run: number, durationMs = RUN_DURATION_MS, { everyBitNoisy = false } = {}): SyntheticLine[] {
  const start = FIRST_RUN_START + (run - 1) * RUN_SPACING_MS;
  const lapMs = 61_000 + 1_700 * ((run * 3) % 7);
  const effort = 1 - 0.035 * ((run * 5) % 8);
  const count = durationMs / PERIOD_MS;

  return SYNTHETIC_TOPICS.map(({ topic, unit, step, noise: spread, signal }, t) => {
    const random = noise(run * 1000 + t);
    const gaussian = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
    const clock = start + Math.floor(random() * PERIOD_MS);
    const times = new Float64Array(count);
    const values = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      const elapsed = i * PERIOD_MS;
      const pace = effort * paceAt(elapsed / lapMs);
      const accelerating = 8 * (effort * paceAt((elapsed + 1000) / lapMs) - pace);
      const value = signal({ minutes: elapsed / 60_000, pace, accelerating }) + spread * gaussian();
      times[i] = clock + elapsed + Math.round(0.8 * gaussian());
      // Dividing by a whole number is what makes 4013 bits of 0.1 V exactly 401.3
      values[i] = asSent(step && !everyBitNoisy ? Math.round(value / step) / Math.round(1 / step) : value);
    }
    return { topic, unit, times: times.sort(), values };
  });
}
