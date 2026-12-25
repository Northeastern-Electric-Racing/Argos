import { bound, Extent, SavedSeries } from '../graph-page/graph/saved-chart.utils';
import { Points } from '../graph-page/saved-graphs/graph-levels.utils';
import { GraphToSave, lineKey } from '../graph-page/saved-graphs/saved-graph.utils';
import { GraphData } from 'src/utils/types.utils';

/** The graph-storage spikes' shared load: each graph is 10 topics at 100 Hz for 20 minutes. */
const LINE_POINTS = 120_000;
const PERIOD_MS = 10;
/** Nov 14 2026, 14:05 UTC; each graph is recorded a day and 7 minutes after the last. */
const FIRST_START = 1_794_665_100_000;
const START_STEP_MS = 86_400_000 + 7 * 60_000;

/** mulberry32: a small seeded generator, so a graph can be made again to check what was stored. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * A value as the client gets it: scylla-server keeps 32-bit floats and writes each as the shortest decimal that reads
 * back as the same one, which the client then reads as a 64-bit number.
 */
function throughServer(value: number): number {
  const float = Math.fround(value);
  for (let digits = 6; digits < 9; digits++) {
    const short = Number(float.toPrecision(digits));
    if (Math.fround(short) === float) return short;
  }
  return Number(float.toPrecision(9));
}

/**
 * Each topic's value from where the car is in its lap (0 to 1), its speed (mph) and how far into the Run it is (0 to 1),
 * the noise on it, and the step its sensor reports in (0 for a full 32-bit float).
 */
type Car = { lap: number; speed: number; run: number; pull: number };
const TOPICS: { topic: string; unit: string; value: (car: Car) => number; noise: number; step: number }[] = [
  { topic: 'VCU/CarState/Speed', unit: 'mph', value: ({ speed }) => speed, noise: 0.4, step: 0 },
  { topic: 'BMS/Pack/Voltage', unit: 'V', value: ({ run, pull }) => 118 - 14 * run - 0.05 * pull, noise: 0.6, step: 0.1 },
  { topic: 'BMS/Pack/Current', unit: 'A', value: ({ pull }) => pull, noise: 3, step: 0 },
  { topic: 'BMS/Cells/Temp_Avg_Value', unit: 'C', value: ({ run }) => 27 + 19 * run, noise: 0.15, step: 0 },
  { topic: 'DTI/Temps/Motor', unit: 'C', value: ({ run, speed }) => 40 + 34 * run + speed / 30, noise: 0.5, step: 0.1 },
  { topic: 'DTI/Power/AC_Current', unit: 'A', value: ({ pull }) => 0.8 * pull + 4, noise: 4, step: 0 },
  { topic: 'VCU/Pedals/Accel_Percent', unit: '%', value: ({ pull }) => Math.max(0, pull) * 0.9, noise: 0.8, step: 0.01 },
  { topic: 'VCU/Pedals/Brake_Pressure', unit: 'psi', value: ({ pull }) => Math.max(0, -pull) * 2.2, noise: 1.2, step: 0 },
  { topic: 'MPU/Sense/Accel_X', unit: 'g', value: ({ pull }) => pull / 80, noise: 0.12, step: 0 },
  { topic: 'MPU/Sense/Accel_Y', unit: 'g', value: ({ lap }) => 1.3 * Math.sin(lap * 6 * Math.PI), noise: 0.15, step: 0 }
];

/** Points in one full-size graph. */
export const BENCH_GRAPH_POINTS = TOPICS.length * LINE_POINTS;

/** Graph number n (from 1): the same laps as the others, at its own pace, with its own noise. */
export function benchGraph(n: number, linePoints = LINE_POINTS): GraphToSave {
  const start = FIRST_START + (n - 1) * START_STEP_MS;
  const lapMs = 74_000 + ((n * 37) % 11) * 600;
  const pace = 1 - ((n * 53) % 7) / 60;
  return {
    name: `Run ${100 + n}`,
    source: `Run #${100 + n}`,
    lines: TOPICS.map(({ topic, unit, value, noise, step }, line) => {
      const next = random(n * 1_000 + line);
      const times = new Float64Array(linePoints);
      const values = new Float64Array(linePoints);
      let drift = 0;
      for (let i = 0; i < linePoints; i++) {
        times[i] = start + i * PERIOD_MS + Math.floor(next() * 3) - 1;
        const elapsed = i * PERIOD_MS;
        const lap = (elapsed % lapMs) / lapMs;
        const speed = pace * (34 + 13 * Math.sin(lap * 4 * Math.PI) + 7 * Math.sin(lap * 10 * Math.PI + 1));
        const pull = 45 * Math.cos(lap * 4 * Math.PI) + 40 * Math.cos(lap * 10 * Math.PI + 1) + 25;
        drift = 0.98 * drift + (next() - 0.5) * noise * 0.4;
        const raw = value({ lap, speed, run: elapsed / 1_200_000, pull }) + drift + (next() + next() - 1) * noise;
        values[i] = throughServer(step ? Math.round(raw / step) * step : raw);
      }
      return { topic, unit, index: 0, points: { times, values } };
    })
  };
}

/** #861's JSON as the in-memory series #1099 draws: the least memory a graph opened from that JSON can take today. */
export function fromJson(text: string): SavedSeries[] {
  const { graph } = JSON.parse(text) as { graph: { series: { topic: string; lines: [number, number][][] }[] } };
  return graph.series.flatMap(({ topic, lines }) =>
    lines.map((line, index) => {
      const times = new Float64Array(line.length);
      const values = new Float64Array(line.length);
      line.forEach(([time, value], i) => {
        times[i] = time;
        values[i] = value;
      });
      return { key: lineKey({ topic, index }), times, values };
    })
  );
}

/** How many points drawn for a view aren't exactly the original ones in it: missing, changed or added. */
export function countWrongPoints(drawn: readonly GraphData[], { times, values }: Points, { min, max }: Extent): number {
  const originals = new Map<number, number>();
  for (let i = bound(times, min); i < bound(times, max, true); i++) originals.set(times[i], values[i]);
  const inView = drawn.filter(({ x }) => x >= min && x <= max);
  const right = inView.filter(({ x, y }) => originals.has(x) && Object.is(originals.get(x), y)).length;
  return originals.size - right + (inView.length - right);
}
