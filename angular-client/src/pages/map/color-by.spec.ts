import { TestBed } from '@angular/core/testing';
import { colorAt, colorScale, focusGradient, niceTicks } from './color-by';
import { lap1, lap2, lateBraking, live, profile, setup, steady } from './color-by.testing';
import { MapPageService } from './map-page.service';
import { lap, laps, liveLap } from './map.testing';

/** The focus line's gradient stops on the page's scale, as [how far along the line, color] */
const stops = (page: MapPageService) => {
  const flat = focusGradient(page.tickedLines()[0], page.tickedLaps()[0], colorScale(page));
  return flat.flatMap((at, index) => (index % 2 === 0 ? [[at, flat[index + 1]]] : []));
};

describe('niceTicks', () => {
  it('marks five round values from below the lowest to above the highest', () => {
    expect(niceTicks(23, 97)).toEqual([20, 40, 60, 80, 100]);
    expect(niceTicks(0, 172)).toEqual([0, 50, 100, 150, 200]);
    expect(niceTicks(52, 198)).toEqual([40, 80, 120, 160, 200]);
  });

  it('adds a step toward 0, or past the highest, to make five', () => {
    // 40 to 100 in 20s, and a step under
    expect(niceTicks(55, 98)).toEqual([20, 40, 60, 80, 100]);
    // -20 to 40 in 20s, and a step over
    expect(niceTicks(-15, 40)).toEqual([-20, 0, 20, 40, 60]);
  });

  it('steps by 3 × 10ⁿ where 4 would leave a step unused', () => {
    expect(niceTicks(20, 110)).toEqual([0, 30, 60, 90, 120]);
    expect(niceTicks(-5, 80)).toEqual([-30, 0, 30, 60, 90]);
  });

  it('marks a difference evenly about 0', () => {
    expect(niceTicks(-7.3, 7.3)).toEqual([-8, -4, 0, 4, 8]);
    expect(niceTicks(-1.8, 1.8)).toEqual([-2, -1, 0, 1, 2]);
  });

  it('steps by 6 or 8 × 10ⁿ where 10 would leave half the scale unused', () => {
    expect(niceTicks(-12, 12)).toEqual([-12, -6, 0, 6, 12]);
    expect(niceTicks(-15, 15)).toEqual([-16, -8, 0, 8, 16]);
  });

  it('marks laps that do not differ evenly about 0 too', () => {
    expect(niceTicks(-0, 0)).toEqual([-1, -0.5, 0, 0.5, 1]);
  });

  it('marks a small difference in round tenths', () => {
    expect(niceTicks(-0.7, 0.7)).toEqual([-0.8, -0.4, 0, 0.4, 0.8]);
    expect(niceTicks(0, 0.7)).toEqual([0, 0.2, 0.4, 0.6, 0.8]);
  });

  it('still spans five steps when every value is the same', () => {
    expect(niceTicks(40, 40)).toEqual([0, 10, 20, 30, 40]);
  });
});

describe('colorAt', () => {
  const stops = [[0, [0, 0, 0]] as const, [10, [100, 200, 50]] as const];

  it('blends the stops either side of a value', () => {
    expect(colorAt(stops, 0)).toBe('rgb(0, 0, 0)');
    expect(colorAt(stops, 5)).toBe('rgb(50, 100, 25)');
  });

  it('takes the end color past either end', () => {
    expect(colorAt(stops, -3)).toBe('rgb(0, 0, 0)');
    expect(colorAt(stops, 12)).toBe('rgb(100, 200, 50)');
  });
});

describe('colorScale', () => {
  it("scales one lap's speed over every lap of the run on the track, the live lap's too, so a speed is one color on every lap", async () => {
    const page = await setup({ ticked: [lap2.startMs] });

    expect(colorScale(page)).toMatchObject({
      title: 'Speed',
      unit: 'km/h',
      ticks: [0, 25, 50, 75, 100],
      ends: null,
      values: [50, 50, 50, 50, 50]
    });
  });

  it('scales HV power from regen in purple through gray at 0 to drive in orange', async () => {
    const page = await setup({ ticked: [lap2.startMs], colorBy: 'hv' });

    expect(colorScale(page)).toMatchObject({
      title: 'HV power',
      unit: 'kW',
      ticks: [-20, 0, 20, 40, 60],
      stops: [
        [-20, [180, 140, 240]],
        [-10, [210, 191, 246]],
        [0, [163, 163, 163]],
        [30, [242, 166, 90]],
        [60, [224, 97, 43]]
      ]
    });
  });

  it('keeps 0 on the HV power scale when the car never regenerates', async () => {
    // HV power 5 to 40 kW
    const page = await setup({ ticked: [lap2.startMs], colorBy: 'hv', runLaps: [lap2] });

    expect(colorScale(page)?.ticks).toEqual([0, 10, 20, 30, 40]);
  });

  it('keeps 0 gray on the HV power scale when the car only regenerates', async () => {
    const regen = { ...lap(0, 4_000), profile: profile([10, 10, 10], [-30, -20, 0]) };
    const page = await setup({
      ticked: [regen.startMs],
      colorBy: 'hv',
      runLaps: [regen],
      liveLapNow: liveLap(4_000, 5_000)
    });

    expect(colorScale(page)?.ticks).toEqual([-30, -20, -10, 0, 10]);
    expect(stops(page).at(-1)?.[1]).toBe('rgb(163, 163, 163)');
  });

  it('scales the speed of a car that never moved from 0 up', async () => {
    const parked = { ...lap(0, 4_000), profile: profile([0, 0, 0]) };
    const page = await setup({ ticked: [parked.startMs], runLaps: [parked], liveLapNow: liveLap(4_000, 5_000) });

    expect(colorScale(page)?.ticks).toEqual([0, 0.25, 0.5, 0.75, 1]);
  });

  it('scales the difference evenly about 0 while comparing, its ends worded by the focus lap', async () => {
    const page = await setup({ ticked: [lap1.startMs, lap2.startMs] });

    expect(colorScale(page)).toMatchObject({
      title: 'Speed Δ',
      unit: 'km/h',
      ticks: [-50, -25, 0, 25, 50],
      ends: ['← lap 2 slower', 'lap 2 faster →'],
      // Lap 2 at 50 km/h all the way, less lap 1 from 0 up to 100
      values: [50, 25, 0, -25, -50]
    });
  });

  it('scales the difference to what most of the lap is within, so a moment far past it leaves the rest their colors', async () => {
    const page = await setup({ ticked: [steady.startMs, lateBraking.startMs], runLaps: [steady, lateBraking] });

    expect(colorScale(page)).toMatchObject({ ticks: [-1, -0.5, 0, 0.5, 1], clipped: true });
    expect(colorScale(page)?.values.at(-1)).toBe(40);
  });

  it('words the HV power difference by the lap that drew more power at each end', async () => {
    const page = await setup({ ticked: [lap1.startMs, lap2.startMs], colorBy: 'hv' });

    expect(colorScale(page)?.ends).toEqual(['← lap 1 more power', 'lap 2 more power →']);
  });

  it("has no difference scale once the live lap compared is untimed, as Compare has no Δ: the line's gray", async () => {
    const page = await setup({ ticked: [lap1.startMs, live.startMs], liveLapNow: { ...live, untimed: true } });

    expect(colorScale(page)).toBeNull();
    expect(new Set(stops(page).map(([, color]) => color))).toEqual(new Set(['#a3a3a3']));
  });

  it('has no scale while Color by is Off, nothing is ticked, or the laps have no values to color by', async () => {
    expect(colorScale(await setup({ ticked: [lap2.startMs], colorBy: 'off' }))).toBeNull();
    TestBed.resetTestingModule();
    expect(colorScale(await setup({ ticked: [] }))).toBeNull();
    TestBed.resetTestingModule();
    const noSpeed = await setup({ ticked: [laps[0].startMs], runLaps: [laps[0]], liveLapNow: liveLap(80_000, 90_000) });
    expect(colorScale(noSpeed)).toBeNull();
  });
});

describe('focusGradient', () => {
  it('colors each fix of the focus line by the speed the car had there, along the line as MapLibre measures it', async () => {
    const page = await setup({ ticked: [lap1.startMs] });

    expect(stops(page)).toEqual([
      [0, 'rgb(140, 124, 230)'],
      [expect.closeTo(0.25, 9), 'rgb(78, 155, 214)'],
      [expect.closeTo(0.5, 9), 'rgb(45, 179, 154)'],
      [expect.closeTo(0.75, 9), 'rgb(134, 207, 78)'],
      [1, 'rgb(253, 231, 37)']
    ]);
  });

  it('colors the focus by its difference from the ghost at the same distance while comparing', async () => {
    const page = await setup({ ticked: [lap1.startMs, lap2.startMs] });

    // Lap 2 at 50 km/h all the way, lap 1 from 0 up to 100
    expect(stops(page).map(([, color]) => color)).toEqual([
      'rgb(47, 181, 201)',
      'rgb(143, 211, 221)',
      'rgb(163, 163, 163)',
      'rgb(229, 143, 174)',
      'rgb(228, 92, 130)'
    ]);
  });

  it('draws the focus gray where its values have a gap, and all gray while Color by is Off', async () => {
    const gappy = { ...lap(0, 4_000), profile: profile([0, null, 50, 75, 100]) };
    const page = await setup({ ticked: [gappy.startMs], runLaps: [gappy] });

    expect(stops(page)[1][1]).toBe('#a3a3a3');

    page.colorBy.set('off');
    expect(new Set(stops(page).map(([, color]) => color))).toEqual(new Set(['#a3a3a3']));
  });

  it("draws the live lap's line gray from the newest fix scylla has measured it to, until it has the rest", async () => {
    const page = await setup({ ticked: [live.startMs], seconds: [8, 9, 10, 11, 12] });

    expect(stops(page).map(([, color]) => color === '#a3a3a3')).toEqual([false, false, false, true, true]);
  });

  it('clears the line across a GPS gap, as the trace leaves it out, Off too', async () => {
    const gapped = { ...lap(0, 8_000), profile: profile([50]) };
    const page = await setup({ ticked: [gapped.startMs], colorBy: 'off', seconds: [0, 1, 2, 6, 7, 8], runLaps: [gapped] });

    expect(stops(page).map(([at, color]) => [Number((at as number).toFixed(4)), color])).toEqual([
      [0, '#a3a3a3'],
      [0.125, '#a3a3a3'],
      [0.25, '#a3a3a3'],
      [0.25, 'rgba(0, 0, 0, 0)'],
      [0.75, 'rgba(0, 0, 0, 0)'],
      [0.75, '#a3a3a3'],
      [0.875, '#a3a3a3'],
      [1, '#a3a3a3']
    ]);
  });

  it('draws a lap gray until its samples load, on the scale it will have', async () => {
    const page = await setup({ ticked: [lap1.startMs], loaded: false });

    expect(colorScale(page)?.ticks).toEqual([0, 25, 50, 75, 100]);
    expect(new Set(stops(page).map(([, color]) => color))).toEqual(new Set(['#a3a3a3']));
  });

  it('has no gradient with no lap ticked', async () => {
    expect(stops(await setup({ ticked: [] }))).toEqual([]);
  });
});
