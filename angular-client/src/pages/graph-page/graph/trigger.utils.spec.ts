import { signal } from '@angular/core';
import { SavedSeries } from './saved-chart.utils';
import { createTrigger, findCrossings, HOLD_MS, midLevel, TriggerCondition } from './trigger.utils';

const series = (points: [number, number][], key = 'V 0'): SavedSeries => ({
  key,
  times: Float64Array.from(points, ([t]) => t),
  values: Float64Array.from(points, ([, v]) => v)
});
/** Values every `period` ms from 0. */
const every = (period: number, values: number[], from = 0) => values.map((v, i): [number, number] => [from + i * period, v]);
const RISING: TriggerCondition = { level: 50, edge: 'rising' };
const crossings = (points: [number, number][], condition = RISING) =>
  findCrossings(series(points), condition).map(({ time }) => time);

describe('findCrossings', () => {
  it('interpolates the crossing between the two samples either side of the level', () => {
    // 0 at 100 ms, 80 at 200 ms: the line drawn between them passes 50 at 162.5 ms
    expect(findCrossings(series(every(100, [0, 0, 80, 100, 100])), RISING)).toEqual([{ time: 162.5, gapMs: 100 }]);
  });

  it('finds every crossing the way asked for, and none the other way', () => {
    const points = every(100, [0, 0, 100, 100, 100, 0, 0, 0, 100, 100, 100]);

    expect(crossings(points)).toEqual([150, 750]);
    expect(crossings(points, { level: 50, edge: 'falling' })).toEqual([450]);
  });

  it('finds none in a signal that never gets past the level, or that starts past it and stays', () => {
    expect(crossings(every(100, [0, 50, 50, 50, 0]))).toEqual([]);
    expect(crossings(every(100, [90, 90, 90]))).toEqual([]);
    expect(crossings([])).toEqual([]);
  });

  it('puts the crossing of a signal resting on the level at the sample it leaves from', () => {
    expect(crossings(every(100, [0, 0, 10, 20, 30]), { level: 0, edge: 'rising' })).toEqual([100]);
  });

  it('ignores a one-sample glitch, however slow the topic', () => {
    expect(crossings(every(10, [0, 0, 100, 0, 0, ...Array<number>(20).fill(0)]))).toEqual([]);
    expect(crossings(every(1_000, [0, 100, 0, 0, 0]))).toEqual([]);
  });

  it('counts chatter about the level as the one crossing it settles from', () => {
    const past = Array<number>(20).fill(60);
    // Past the level for 10 ms, back, past it for 20 ms, back, then past it for good
    expect(crossings(every(10, [40, 40, 60, 40, 60, 60, 40, 40, ...past]))).toEqual([75]);
  });

  it('does not count a dip shorter than the hold as a second crossing', () => {
    const past = Array<number>(20).fill(60);
    expect(crossings(every(10, [40, 40, ...past, 40, 40, ...past]))).toEqual([15]);
  });

  it('needs the signal to stay past the level for the hold', () => {
    const held = (ms: number) => every(10, [0, 0, ...Array<number>(ms / 10).fill(100), 0, 0, 0]);
    expect(crossings(held(HOLD_MS - 20))).toEqual([]);
    expect(crossings(held(HOLD_MS + 20))).toEqual([15]);
  });

  it('skips values that are not numbers', () => {
    expect(crossings(every(100, [0, NaN, 0, NaN, 100, 100, 100]))).toEqual([300]);
  });

  it('takes the first sample past the level, not a point between, across a long gap in the data', () => {
    const points: [number, number][] = [...every(100, [0, 0]), ...every(100, [100, 100, 100], 5_100)];

    expect(findCrossings(series(points), RISING)).toEqual([{ time: 5_100, gapMs: 5_000 }]);
  });
});

describe('midLevel', () => {
  it("is half way up the signal's range", () => {
    expect(midLevel(Float64Array.from([-20, 5, 100]))).toBe(40);
  });

  it('is rounded to three digits of the range, for a readable starting value', () => {
    expect(midLevel(Float64Array.from([0.123456, 1.98765]))).toBe(1.06);
    expect(midLevel(Float64Array.from([401.2345, 401.9876]))).toBe(401.611);
  });

  it('is that value for a flat signal, and 0 for an empty one', () => {
    expect(midLevel(Float64Array.from([3, 3]))).toBe(3);
    expect(midLevel(new Float64Array())).toBe(0);
  });
});

describe('createTrigger', () => {
  /** A Run at 100 Hz whose V rises past 50 at each of `launches` (ms from `start`) for 1 s. */
  const run = (start: number, launches: number[], key = 'V 0', duration = 20_000) =>
    series(
      Array.from({ length: duration / 10 }, (_, i): [number, number] => {
        const t = i * 10;
        return [start + t, launches.some((at) => t > at && t <= at + 1_000) ? 100 : 0];
      }),
      key
    );
  const SAVED_START = 1_000_000;
  const LIVE_START = 5_000_000;

  function setup({ launches = [6_000], live = ['V 0'], extra = [] as SavedSeries[] } = {}) {
    const savedGraph = signal<readonly SavedSeries[]>([run(SAVED_START, launches), ...extra]);
    const plottable = signal<(key: string) => boolean>((key) => live.includes(key));
    const realTime = signal(true);
    // By default the saved graph starts where live plotting starts
    const placementMs = signal(LIVE_START - SAVED_START);
    const trigger = createTrigger({ savedGraph, plottable, realTime, savedStart: signal(SAVED_START), placementMs });
    /** Feeds the live Run's samples from `from` to `to` (ms from its start). */
    const feed = (liveRun: SavedSeries, from: number, to: number) => {
      liveRun.times.forEach((t, i) => {
        if (t >= LIVE_START + from && t < LIVE_START + to) trigger.push(liveRun.key, t, liveRun.values[i]);
      });
    };
    return { trigger, savedGraph, plottable, realTime, placementMs, feed };
  }

  it("starts at the saved signal's middle, rising, on its first crossing, with the saved graph where it was", () => {
    const { trigger } = setup({ launches: [6_000, 12_000] });

    expect([trigger.key(), trigger.level(), trigger.edge()]).toEqual(['V 0', 50, 'rising']);
    expect(trigger.crossings().length).toBe(2);
    expect(trigger.savedCrossing()?.time).toBe(SAVED_START + 6_005);
    expect(trigger.waiting()).toBe(false);
    expect(trigger.shiftMs()).toBe(0);
  });

  it('offers only the saved signals that are also plotted live', () => {
    const { trigger } = setup({ extra: [run(SAVED_START, [1_000], 'I 0')], live: ['I 0'] });

    expect(trigger.signals()).toEqual(['I 0']);
    expect(trigger.key()).toBe('I 0');
  });

  it('waits when armed, then shifts the saved crossing onto the live one', () => {
    const { trigger, feed } = setup();
    const live = run(LIVE_START, [13_000]);
    trigger.arm();

    feed(live, 0, 13_000);
    expect(trigger.waiting()).toBe(true);
    expect(trigger.shiftMs()).toBe(0);

    feed(live, 13_000, 13_200);
    expect(trigger.waiting()).toBe(false);
    // The live car launched 13 s in and the saved one 6 s in: 7 s later
    expect(trigger.shiftMs()).toBe(7_000);
  });

  it('shifts the saved graph earlier when the live Run launches sooner', () => {
    const { trigger, feed } = setup();
    trigger.arm();
    feed(run(LIVE_START, [2_000]), 0, 3_000);

    expect(trigger.shiftMs()).toBe(-4_000);
  });

  it('ignores the live signal until it is armed, and other signals always', () => {
    const { trigger, feed } = setup();
    feed(run(LIVE_START, [1_000]), 0, 3_000);
    trigger.arm();
    feed(run(LIVE_START, [4_000], 'I 0'), 3_000, 6_000);

    expect(trigger.waiting()).toBe(true);
  });

  it('waits for the next crossing when armed while the signal is already past the level', () => {
    const { trigger, feed } = setup();
    trigger.arm();
    const live = run(LIVE_START, [1_000, 8_000]);
    feed(live, 1_500, 8_000);
    expect(trigger.waiting()).toBe(true);
    expect(trigger.shiftMs()).toBe(0);

    feed(live, 8_000, 8_500);
    expect(trigger.shiftMs()).toBe(2_000);
  });

  it('lines up on whichever saved crossing is chosen, before or after it fires', () => {
    const { trigger, feed } = setup({ launches: [6_000, 12_000] });
    trigger.chooseCrossing(1);
    trigger.arm();
    feed(run(LIVE_START, [13_000]), 0, 14_000);
    expect(trigger.shiftMs()).toBe(1_000);

    trigger.chooseCrossing(0);
    expect(trigger.shiftMs()).toBe(7_000);
  });

  it('goes on to a later live crossing that has already happened, without waiting', () => {
    const { trigger, feed } = setup();
    // A blip of the pedal at 3 s fires it; the launch is at 13 s
    trigger.arm();
    feed(run(LIVE_START, [3_000, 13_000]), 0, 15_000);
    expect(trigger.shiftMs()).toBe(-3_000);

    trigger.next();
    expect(trigger.waiting()).toBe(false);
    expect(trigger.shiftMs()).toBe(7_000);
  });

  it('waits for the next live crossing when there is none yet, and goes back to the last on cancel', () => {
    const { trigger, feed } = setup();
    const live = run(LIVE_START, [3_000, 13_000]);
    trigger.arm();
    feed(live, 0, 5_000);

    trigger.next();
    expect(trigger.waiting()).toBe(true);
    trigger.cancel();
    expect(trigger.waiting()).toBe(false);
    expect(trigger.shiftMs()).toBe(-3_000);

    trigger.next();
    feed(live, 5_000, 14_000);
    expect(trigger.shiftMs()).toBe(7_000);
  });

  it('puts the saved graph back, and stops watching', () => {
    const { trigger, feed } = setup();
    const live = run(LIVE_START, [3_000, 13_000]);
    trigger.arm();
    feed(live, 0, 5_000);
    trigger.putBack();
    feed(live, 5_000, 15_000);

    expect(trigger.linedUp()).toBeUndefined();
    expect(trigger.waiting()).toBe(false);
    expect(trigger.shiftMs()).toBe(0);
  });

  it('cannot be armed without a saved crossing to line up on', () => {
    const { trigger } = setup();
    trigger.level.set(500);
    trigger.arm();
    expect(trigger.savedCrossing()).toBeUndefined();
    expect(trigger.waiting()).toBe(false);

    trigger.level.set(null);
    trigger.arm();
    expect(trigger.waiting()).toBe(false);
  });

  it('starts over with another saved graph, and in historical mode', () => {
    const { trigger, feed, savedGraph, realTime } = setup();
    trigger.arm();
    feed(run(LIVE_START, [13_000]), 0, 14_000);
    savedGraph.set([run(SAVED_START, [4_000])]);
    expect(trigger.shiftMs()).toBe(0);

    trigger.arm();
    realTime.set(false);
    expect(trigger.waiting()).toBe(false);
  });

  it('stops waiting when its signal leaves the live graph, so the live lines are not held back for nothing', () => {
    const { trigger, plottable } = setup();
    trigger.arm();
    plottable.set(() => false);

    expect(trigger.waiting()).toBe(false);
  });

  it('keeps the saved graph lined up when its signal is taken off the live graph afterwards', () => {
    const { trigger, plottable, feed } = setup({ extra: [run(SAVED_START, [1_000], 'I 0')], live: ['V 0', 'I 0'] });
    trigger.arm();
    feed(run(LIVE_START, [13_000]), 0, 14_000);
    plottable.set((key) => key === 'I 0');
    expect(trigger.shiftMs()).toBe(7_000);

    trigger.putBack();
    expect(trigger.key()).toBe('I 0');
  });
});
