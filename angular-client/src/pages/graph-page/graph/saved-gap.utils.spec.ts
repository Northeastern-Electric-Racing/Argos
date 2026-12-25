import { compareAt, nearestRows, placeReadout, readSavedLine, type GapRow } from './saved-gap.utils';
import { SavedSeries } from './saved-chart.utils';

const saved = (points: [number, number][], key = 'V 0'): SavedSeries => ({
  key,
  times: Float64Array.from(points, ([t]) => t),
  values: Float64Array.from(points, ([, v]) => v)
});

describe('readSavedLine', () => {
  const line = saved([
    [0, 10],
    [100, 20],
    [200, 0]
  ]);

  it('is the saved sample itself at its own time', () => {
    const sample = { x: 100, y: 20 };
    expect(readSavedLine(line, 100)).toEqual({ value: 20, before: sample, after: sample });
  });

  it('is on the straight line between the samples either side, and says which they are', () => {
    expect(readSavedLine(line, 125)).toEqual({ value: 15, before: { x: 100, y: 20 }, after: { x: 200, y: 0 } });
  });

  it('is nothing before the first sample, after the last, or with none', () => {
    expect(readSavedLine(line, -1)).toBeNull();
    expect(readSavedLine(line, 201)).toBeNull();
    expect(readSavedLine(saved([]), 0)).toBeNull();
  });

  it('is nothing in a gap, where the line is drawn but nothing was measured', () => {
    // Every 100 ms, but for 1 s without samples from 300
    const gappy = saved([0, 100, 200, 300, 1_300, 1_400, 1_500].map((t) => [t, t]));

    expect(readSavedLine(gappy, 250)?.value).toBe(250);
    expect(readSavedLine(gappy, 310)).toBeNull();
    expect(readSavedLine(gappy, 800)).toBeNull();
    expect(readSavedLine(gappy, 1_300)?.value).toBe(1_300);
  });

  it("judges a gap by the topic's own rate, so a slow topic, or one lost sample, still reads", () => {
    expect(readSavedLine(saved([0, 5_000, 10_000].map((t) => [t, t])), 7_000)?.value).toBe(7_000);
    expect(readSavedLine(saved([0, 100, 200, 400, 500].map((t) => [t, t])), 300)?.value).toBe(300);
  });

  it('stays within the error of a straight line across a curve, h^2 / 8 of its bend', () => {
    // A 5 s, amplitude 10 swing saved every 100 ms
    const w = (2 * Math.PI) / 5_000;
    const curve = (t: number) => 10 * Math.sin(w * t);
    const series = saved(Array.from({ length: 101 }, (_, i) => [i * 100, curve(i * 100)]));
    const worst = (100 ** 2 / 8) * 10 * w ** 2;

    for (let t = 0; t <= 10_000; t += 7) {
      expect(Math.abs(readSavedLine(series, t)!.value - curve(t))).toBeLessThanOrEqual(worst);
    }
    expect(worst).toBeLessThan(0.02);
  });

  it('never changes the saved samples', () => {
    const { times, values } = line;
    const before = [Array.from(times), Array.from(values)];

    for (let t = -50; t < 250; t++) readSavedLine(line, t);

    expect([Array.from(times), Array.from(values)]).toEqual(before);
  });
});

describe('compareAt', () => {
  const line = saved([
    [0, 10],
    [100, 11],
    [200, 12]
  ]);

  it('reads the saved line at the live sample’s own time, not the pointer’s', () => {
    // The pointer is at 40, but the live sample it hovers was taken at 50
    expect(compareAt(line, 40, { x: 50, y: 12.5 })).toMatchObject({ time: 50, live: 12.5, saved: 10.5, gap: 2 });
  });

  it('is negative where live is under saved', () => {
    expect(compareAt(line, 100, { x: 100, y: 9 })).toMatchObject({ live: 9, saved: 11, gap: -2, unsure: false });
  });

  it('shows no more decimals than the samples it comes from, and columns that add up', () => {
    const row = compareAt(line, 130, { x: 130, y: 10.25 })!;

    expect(row).toMatchObject({ decimals: 2, live: 10.25, saved: 11.3, gap: -1.05 });
    // Whole numbers in, whole numbers out
    expect(compareAt(line, 130, { x: 130, y: 14 })).toMatchObject({ decimals: 0, live: 14, saved: 11, gap: 3 });
  });

  it('keeps to four decimals, so a 32-bit float reads as the value it was sent as', () => {
    const float = saved([[0, Math.fround(3.3)]]);

    expect(compareAt(float, 0, { x: 0, y: 3.4 })).toMatchObject({ decimals: 1, saved: 3.3, gap: 0.1 });
  });

  it('is unsure of the gap while live is between the two saved samples it is read from', () => {
    expect(compareAt(line, 50, { x: 50, y: 10.9 })).toMatchObject({ gap: 0.4, unsure: true });
    expect(compareAt(line, 50, { x: 50, y: 11.2 })).toMatchObject({ gap: 0.7, unsure: false });
    // On a saved sample, or a flat stretch, there is nothing to be unsure of
    expect(compareAt(line, 100, { x: 100, y: 11 })).toMatchObject({ gap: 0, unsure: false });
    const flat = saved([
      [0, 5],
      [100, 5]
    ]);
    expect(compareAt(flat, 50, { x: 50, y: 5 })).toMatchObject({ gap: 0, unsure: false });
  });

  it('has no gap without one of the two, and reads the saved line at the pointer when there is no live sample', () => {
    expect(compareAt(line, 150, null)).toMatchObject({ time: 150, live: null, saved: 12, gap: null });
    expect(compareAt(line, 900, { x: 900, y: 1 })).toMatchObject({ time: 900, live: 1, saved: null, gap: null });
    expect(compareAt(undefined, 900, { x: 900, y: 1 })).toMatchObject({ live: 1, saved: null, gap: null });
    expect(compareAt(line, 900, null)).toBeNull();
  });
});

describe('nearestRows', () => {
  const row = (key: string, liveY: number | null, savedY: number | null) => ({ key, liveY, savedY }) as GapRow;
  const rows = [row('A', 10, 30), row('B', 100, null), row('C', null, 200), row('D', 300, 320)];
  const keys = (y: number, limit: number) => nearestRows(rows, y, limit).shown.map(({ key }) => key);

  it('focuses the topic whose live or saved point is nearest the pointer, anywhere in the gap between them', () => {
    expect(nearestRows(rows, 25, 9).focus.key).toBe('A');
    expect(nearestRows(rows, 90, 9).focus.key).toBe('B');
    expect(nearestRows(rows, 170, 9).focus.key).toBe('C');
  });

  it('keeps every topic, in order, while they fit, and the nearest ones, still in order, when they do not', () => {
    expect(keys(170, 9)).toEqual(['A', 'B', 'C', 'D']);
    expect(keys(170, 2)).toEqual(['B', 'C']);
    expect(keys(400, 2)).toEqual(['C', 'D']);
  });
});

describe('placeReadout', () => {
  const size = { width: 200, height: 100 };
  const box = { width: 1_000, height: 400 };

  it('sits below-right of the pointer, and flips to its left near the right edge', () => {
    expect(placeReadout({ x: 100, y: 50 }, size, box)).toEqual({ x: 112, y: 62 });
    expect(placeReadout({ x: 900, y: 50 }, size, box)).toEqual({ x: 688, y: 62 });
  });

  it('slides up beside the pointer near the bottom, rather than over the edge', () => {
    expect(placeReadout({ x: 100, y: 380 }, size, box)).toEqual({ x: 112, y: 300 });
  });

  it('goes above or below the pointer, never over it, where neither side has room (phones)', () => {
    const phone = { width: 300, height: 400 };
    expect(placeReadout({ x: 150, y: 100 }, size, phone)).toEqual({ x: 50, y: 112 });
    expect(placeReadout({ x: 150, y: 300 }, size, phone)).toEqual({ x: 50, y: 188 });
  });
});
