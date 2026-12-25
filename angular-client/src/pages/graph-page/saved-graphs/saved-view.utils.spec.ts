import { covers, extentOf, heldSlices, isWhole, nearestPoint, readView, Stretch, toGraphData } from './saved-view.utils';
import { packColumn, packedLine, pointsOf, viewBody } from './saved-view.testing';

describe('readView', () => {
  it('reads each line in the order asked for, exactly as saved', () => {
    const start = 1_766_000_000_000;
    const body = Uint8Array.from([
      // Times as whole milliseconds, values to two decimals
      ...packedLine(3, 3, packColumn(0, [start, start + 10, start + 21]), packColumn(2, [1234, -10, 40_000])),
      ...packedLine(0, 0, packColumn(0, []), packColumn(0, []))
    ]).buffer;

    const [line, empty] = readView(body);

    expect([...line.times]).toEqual([start, start + 10, start + 21]);
    // 12.34 and -0.1 are not what multiplying by 0.01 gives; they are what the decimals parse to
    expect([...line.values]).toEqual([12.34, -0.1, 400]);
    expect(isWhole(line)).toBe(true);
    expect(empty.times.length).toBe(0);
  });

  it('reads differences too long for 32 bits', () => {
    const micros = 2 ** 51;
    const [line] = readView(
      Uint8Array.from(packedLine(9, 2, packColumn(3, [micros, -micros]), packColumn(18, [1, 3]))).buffer
    );

    expect([...line.times]).toEqual([micros / 1e3, -micros / 1e3]);
    expect([...line.values]).toEqual([1e-18, 3e-18]);
    expect(isWhole(line)).toBe(false);
  });

  it('reads numbers that are no short decimal bit for bit', () => {
    const awkward = [-0, 0.1 + 0.2, Number.MIN_VALUE, Number.MAX_VALUE, 1 / 3];
    const points = { times: Float64Array.from(awkward), values: Float64Array.from(awkward) };

    const [line] = readView(viewBody([{ ...points, saved: 5 }]));

    expect([...line.times].every((n, i) => Object.is(n, awkward[i]))).toBe(true);
    expect([...line.values].every((n, i) => Object.is(n, awkward[i]))).toBe(true);
  });
});

describe('what is held of a line', () => {
  const stretch = (from: number, to: number, columnMs: number, pairs: [number, number][], saved = 1e6): Stretch => ({
    from,
    to,
    columnMs,
    saved,
    ...pointsOf(pairs)
  });
  /** The whole line, a point every 100 ms, from thinning 0..1000. */
  const overview = stretch(
    -Infinity,
    Infinity,
    100,
    Array.from({ length: 11 }, (_, i): [number, number] => [i * 100, i])
  );
  /** 300..500 at a point every 20 ms. */
  const detail = stretch(
    300,
    500,
    10,
    Array.from({ length: 11 }, (_, i): [number, number] => [300 + i * 20, 50 + i])
  );
  const xs = (min: number, max: number, columnMs = 1) =>
    toGraphData(heldSlices(overview, detail, { min, max, columnMs })).map(({ x }) => x);

  it('covers a view it reaches across, at the plot’s resolution or with every point', () => {
    const view = { min: 320, max: 480, columnMs: 10 };
    expect(covers(detail, view)).toBe(true);
    expect(covers(detail, { ...view, columnMs: 9 })).toBe(false);
    expect(covers({ ...detail, saved: detail.times.length }, { ...view, columnMs: 0.01 })).toBe(true);
    expect(covers(detail, { ...view, max: 501 })).toBe(false);
    expect(covers(undefined, view)).toBe(false);
  });

  it('draws the detail for a view inside it, with a point either side', () => {
    expect(xs(330, 370)).toEqual([320, 340, 360, 380]);
  });

  it('draws the overview past the ends of the detail, each time once and in order', () => {
    expect(xs(150, 650)).toEqual([100, 200, ...Array.from({ length: 11 }, (_, i) => 300 + i * 20), 600, 700]);
    expect(xs(450, 650)).toEqual([440, 460, 480, 500, 600, 700]);
  });

  it('draws the overview alone where it is all the plot can show, or there is no detail', () => {
    const all = Array.from({ length: 11 }, (_, i) => i * 100);
    expect(xs(0, 1000, 100)).toEqual(all);
    expect(xs(620, 680)).toEqual([600, 700]);
    const alone = heldSlices(overview, undefined, { min: 0, max: 1000, columnMs: 1 });
    expect(toGraphData(alone).map(({ x }) => x)).toEqual(all);
  });

  it('has nothing to draw before anything arrives', () => {
    expect(heldSlices(undefined, undefined, { min: 0, max: 1, columnMs: 1 })).toEqual([]);
  });

  it('fits only the points in view', () => {
    const slices = heldSlices(overview, detail, { min: 250, max: 340, columnMs: 1 });
    // 300..340 is detail, 50..52; the overview's 2 at 200 is out of view
    expect(extentOf(slices, 250, 340)).toEqual({ min: 50, max: 52 });
    expect(extentOf(slices, 251, 259)).toBeUndefined();
  });

  it('finds the nearest held point, at its own time and value', () => {
    const slices = heldSlices(overview, detail, { min: 0, max: 1000, columnMs: 1 });
    expect(nearestPoint(slices, 333)).toEqual({ x: 340, y: 52 });
    expect(nearestPoint(slices, 940)).toEqual({ x: 900, y: 9 });
    expect(nearestPoint([], 1)).toBeUndefined();
  });
});
