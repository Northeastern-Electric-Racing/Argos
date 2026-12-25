import { distanceToLine, formatShift, NearSample, pickSample } from './match-points.utils';

/** Samples `perPx` to the pixel over 24 px, their y (px) from `yOf`; a sample's time is its x in ms. */
const samples = (yOf: (x: number, i: number) => number, perPx = 10): NearSample[] =>
  Array.from({ length: 24 * perPx + 1 }, (_, i) => {
    const x = 100 + i / perPx;
    const y = yOf(x, i);
    return { x, y, time: x, value: -y };
  });

/** Repeatable noise in [-1, 1]. */
const noise = (i: number) => 2 * ((Math.sin(i * 12.9898) * 43758.5453) % 1);

describe('pickSample', () => {
  it('lands on the foot of a step, whichever side of it the pointer is and up to 2 px wide', () => {
    for (const at of [102, 107, 112, 116, 120]) {
      for (const width of [0.5, 1, 1.4, 2]) {
        const step = samples((x) => 200 - 50 * Math.min(1, Math.max(0, (x - at) / width)));

        expect(pickSample(step, { x: 112, y: 200 })?.time).toBeCloseTo(at, 6);
      }
      const jump = samples((x) => (x < at ? 200 : 150));

      expect(pickSample(jump, { x: 112, y: 200 })?.time).toBeCloseTo(at - 0.1, 6);
    }
  });

  it('lands on the corner where a flat line starts to climb', () => {
    const climb = samples((x) => 200 - 5 * Math.max(0, x - 109));

    expect(pickSample(climb, { x: 112, y: 190 })?.time).toBeCloseTo(109, 1);
  });

  it('lands on a peak', () => {
    const peak = samples((x) => 200 - Math.max(0, 40 - 8 * Math.abs(x - 115)));

    expect(pickSample(peak, { x: 112, y: 180 })?.time).toBeCloseTo(115, 0);
  });

  it('takes the turn nearest the pointer when a bigger one is in reach too', () => {
    const steps = samples((x) => (x < 114 ? 200 : x < 120 ? 180 : 20));

    expect(pickSample(steps, { x: 112, y: 190 })?.time).toBeCloseTo(113.9, 6);
    expect(pickSample(steps, { x: 119, y: 150 })?.time).toBeCloseTo(119.9, 6);
  });

  it('finds the corner through noise', () => {
    const climb = samples((x, i) => 200 - 5 * Math.max(0, x - 109) + 2 * noise(i));

    expect(Math.abs(pickSample(climb, { x: 112, y: 190 })!.time - 109)).toBeLessThan(1);
  });

  it('stays under the pointer on a straight, a flat or a noisy line, which have no turn to land on', () => {
    for (const line of [(x: number) => 200 - 5 * x, () => 200, (_: number, i: number) => 200 + 8 * noise(i)]) {
      expect(pickSample(samples(line), { x: 112, y: 200 })?.time).toBeCloseTo(112, 1);
    }
  });

  it('is not drawn to a lone bad sample', () => {
    const spike = samples((x, i) => (i === 170 ? 20 : 200));

    expect(pickSample(spike, { x: 112, y: 200 })?.time).toBeCloseTo(112, 1);
  });

  it('takes the sample nearest the pointer once samples are far enough apart to aim at', () => {
    const sparse = samples((x) => (x < 112 ? 200 : 150), 0.25);

    expect(pickSample(sparse, { x: 113, y: 151 })).toMatchObject({ x: 112, y: 150 });
    expect(pickSample(sparse, { x: 110, y: 199 })).toMatchObject({ x: 108, y: 200 });
  });

  it('has nothing to take from no samples', () => {
    expect(pickSample([], { x: 0, y: 0 })).toBeUndefined();
  });
});

describe('distanceToLine', () => {
  const line = [
    { x: 0, y: 100 },
    { x: 10, y: 100 },
    { x: 10, y: 0 }
  ];

  it('measures to the line between samples, such as a step halfway up', () => {
    expect(distanceToLine(line, { x: 13, y: 50 })).toBe(3);
    expect(distanceToLine(line, { x: 5, y: 96 })).toBe(4);
  });

  it('measures to the end of a line the pointer is past, and to a lone sample', () => {
    expect(distanceToLine(line, { x: 13, y: -4 })).toBe(5);
    expect(distanceToLine([{ x: 0, y: 0 }], { x: 3, y: 4 })).toBe(5);
  });

  it('is infinite with no line', () => {
    expect(distanceToLine([], { x: 0, y: 0 })).toBe(Infinity);
  });
});

describe('formatShift', () => {
  it('gives the size and direction, to the millisecond', () => {
    expect(formatShift(12_340)).toBe('12.340 s later');
    expect(formatShift(-5)).toBe('0.005 s earlier');
  });

  it('splits out minutes', () => {
    expect(formatShift(-62_050)).toBe('1 min 2.050 s earlier');
  });
});
