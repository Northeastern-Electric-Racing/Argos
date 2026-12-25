import { buildLevels, CHUNK_POINTS, chunkStarts, Points, toPoints } from './graph-levels.utils';
import { diskLine } from './disk-line';
import { ChunkRef } from './chunk-reader';
import { SavedLineView } from '../graph/saved-chart.utils';

const T0 = 1_766_600_000_000;
/** 20 minutes at 100 Hz, noisy, with one spike. */
const SAVED = toPoints(
  Array.from({ length: 120_000 }, (_, i) => ({
    x: T0 + i * 10,
    y: 50 + 20 * Math.sin(i / 900) + Math.sin(i * 7.3) * 3 + (i === 70_001 ? 400 : 0)
  }))
);
const LEVELS = buildLevels(SAVED);
const view = (fromMs: number, toMs: number, width = 1_000): SavedLineView => ({
  min: T0 + fromMs,
  max: T0 + toMs,
  width,
  canvasWidth: width
});
const WHOLE = view(0, 1_200_000);

const chunkOf = ({ times, values }: Points, chunk: number): Points => ({
  times: times.subarray(chunk * CHUNK_POINTS, (chunk + 1) * CHUNK_POINTS),
  values: values.subarray(chunk * CHUNK_POINTS, (chunk + 1) * CHUNK_POINTS)
});

/** A line whose chunks are in memory, or missing, as `isHeld` says; `asked` notes each one drawn from. */
function line({
  isHeld = () => true,
  offsetMs = 0,
  levels = LEVELS
}: { isHeld?: (ref: ChunkRef) => boolean; offsetMs?: number; levels?: Points[] } = {}) {
  const asked: ChunkRef[] = [];
  const source = diskLine({
    graphId: 7,
    line: 0,
    stored: { topic: 'BMS/Volts', unit: 'V', index: 0, levels: levels.map(({ times }) => chunkStarts(times)) },
    outline: levels.at(-1)!,
    chunk: (ref) => {
      asked.push(ref);
      return isHeld(ref) ? chunkOf(levels[ref.level], ref.chunk) : undefined;
    },
    offsetMs
  });
  return { source, asked };
}

/** The saved points from `from` to `to`, as the chart takes them. */
const savedPoints = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => ({ x: SAVED.times[from + i], y: SAVED.values[from + i] }));

describe('disk line', () => {
  it('draws every original point, exactly as saved, once zoomed in far enough to tell them apart', () => {
    const { source, asked } = line();

    const { points, complete } = source.points(view(600_000, 601_000));

    // The second's 101 points, and the one either side, so the line runs on to the plot's edges
    expect(points).toEqual(savedPoints(59_999, 60_102));
    expect(complete).toBe(true);
    expect(new Set(asked.map(({ level }) => level))).toEqual(new Set([0]));
  });

  it.each([
    ['the first second', 0, 1_000, 0, 102],
    ['the last second', 1_199_000, 1_200_000, 119_899, 120_000],
    ['a second across two chunks', (CHUNK_POINTS - 50) * 10, (CHUNK_POINTS + 50) * 10, CHUNK_POINTS - 51, CHUNK_POINTS + 52],
    // The next point is the first of a chunk the view doesn't reach
    ['a second ending on a chunk', (CHUNK_POINTS - 101) * 10, (CHUNK_POINTS - 1) * 10, CHUNK_POINTS - 102, CHUNK_POINTS + 1],
    ['a second starting on a chunk', CHUNK_POINTS * 10, (CHUNK_POINTS + 100) * 10, CHUNK_POINTS - 1, CHUNK_POINTS + 102]
  ])('draws every original point of %s', (_, fromMs, toMs, from, to) => {
    expect(line().source.points(view(fromMs, toMs)).points).toEqual(savedPoints(from, to));
  });

  it('reads only a few chunks at any zoom, the same few however long the graph is', () => {
    for (const span of [1_200_000, 600_000, 200_000, 60_000, 10_000, 1_000]) {
      const { source, asked } = line();
      source.points(view(300_000, 300_000 + span));
      const read = new Set(asked.map(({ level, chunk }) => `${level}/${chunk}`)).size;

      expect(read).toBeLessThanOrEqual(6);
    }
  });

  it('keeps a one-point spike at its own time and value when zoomed all the way out', () => {
    const { points } = line().source.points(WHOLE);

    expect(points).toContainEqual({ x: SAVED.times[70_001], y: SAVED.values[70_001] });
  });

  it('hands the chart at most two points a pixel column, plus the ends, all of them saved ones', () => {
    const saved = new Map(savedPoints(0, 120_000).map(({ x, y }) => [x, y]));

    for (const span of [1_200_000, 400_000, 90_000]) {
      const { points } = line().source.points(view(0, span));

      expect(points.length).toBeLessThanOrEqual(2 * 1_000 + 12);
      expect(points.every(({ x, y }) => saved.get(x) === y)).toBe(true);
      expect(points.every(({ x }, i) => i === 0 || x > points[i - 1].x)).toBe(true);
    }
  });

  it('draws the outline it has where chunks are still being read, so a zoom never leaves a hole', () => {
    const { source } = line({ isHeld: ({ chunk }) => chunk % 2 === 0 });

    const { points, complete } = source.points(view(100_000, 180_000));

    expect(complete).toBe(false);
    expect(points[0].x).toBeLessThanOrEqual(T0 + 100_000);
    const gaps = points.slice(1).map(({ x }, i) => x - points[i].x);
    // The outline has a point at least every 128 saved ones
    expect(Math.max(...gaps)).toBeLessThanOrEqual(1_280);
  });

  it('draws at another time by its offset, leaving values and saved times alone', () => {
    const { source } = line({ offsetMs: 3_600_000 });

    const { points } = source.points(view(3_600_000 + 5_000, 3_600_000 + 6_000));

    expect(points).toEqual(savedPoints(499, 602).map(({ x, y }) => ({ x: x + 3_600_000, y })));
  });

  it("fits the y-axis to the view's own values", () => {
    const { source } = line();
    const inView = SAVED.values.subarray(60_000, 60_101);

    expect(source.extent(view(600_000, 601_000))).toEqual({ min: Math.min(...inView), max: Math.max(...inView) });
    expect(source.extent(WHOLE)!.max).toBe(SAVED.values[70_001]);
    expect(source.extent(view(-5_000, -1_000))).toBeUndefined();
  });

  it('keeps every point of a burst at one instant', () => {
    const burst = toPoints([
      ...Array.from({ length: 50 }, (_, i) => ({ x: T0 + 500, y: (i * 7) % 50 })),
      { x: T0 + 900, y: 1 }
    ]);

    expect(line({ levels: buildLevels(burst) }).source.points(view(0, 1_000)).points.length).toBe(51);
  });

  it('is not thrown by values that are not numbers', () => {
    const gappy = toPoints(Array.from({ length: 10_000 }, (_, i) => ({ x: T0 + i * 10, y: i % 3 ? i : NaN })));
    const { source } = line({ levels: buildLevels(gappy) });

    expect(source.extent(view(0, 100_000))).toEqual({ min: 1, max: 9_998 });
    const { points } = source.points(view(0, 100_000));
    expect(Math.max(...points.map(({ y }) => y).filter((y) => !Number.isNaN(y)))).toBe(9_998);
  });
});
