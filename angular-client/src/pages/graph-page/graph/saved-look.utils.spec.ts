import { SERIES_COLORS } from './graph-chart.utils';
import { BADGE_COLUMNS, badgeTimes, isTooBusyToDash, savedLineColor, savedLook } from './saved-look.utils';

const PAGE = '#101010';

/**
 * What each kind of color vision sees of a linear-RGB color: Machado et al. (2009) at full severity, and no color
 * vision at all, which keeps only luminance.
 */
const VISION: Record<string, number[][]> = {
  normal: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1]
  ],
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998]
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881]
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039]
  ],
  achromatopsia: [
    [0.2126, 0.7152, 0.0722],
    [0.2126, 0.7152, 0.0722],
    [0.2126, 0.7152, 0.0722]
  ]
};

/** WCAG contrast between two #rrggbb colors, as seen with `vision`. */
function contrast(a: string, b: string, vision: number[][] = VISION['normal']): number {
  const [hi, lo] = [a, b]
    .map((hex) => {
      const linear = [1, 3, 5]
        .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      const [r, g, b_] = vision.map((row) =>
        Math.min(
          1,
          Math.max(
            0,
            row.reduce((sum, m, i) => sum + m * linear[i], 0)
          )
        )
      );
      return 0.2126 * r + 0.7152 * g + 0.0722 * b_;
    })
    .sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe('savedLook', () => {
  const looks = Array.from({ length: 5 }, (_, slot) => savedLook(slot));

  it('gives five saved graphs a letter, a badge shape and a dash that no other one has', () => {
    expect(looks.map(({ letter }) => letter)).toEqual(['A', 'B', 'C', 'D', 'E']);
    expect(new Set(looks.map(({ badge }) => badge)).size).toBe(5);
    expect(new Set(looks.map(({ dash }) => dash.join())).size).toBe(5);
  });

  it('draws the first with solid lines, as a single saved graph always was', () => {
    expect(looks[0].dash).toEqual([]);
  });

  it('keeps letters unique past five, where shapes and dashes come round again', () => {
    expect(savedLook(6)).toEqual({ ...savedLook(1), slot: 6, letter: 'G' });
  });
});

describe('savedLineColor', () => {
  it('is opaque, so saved lines piled on each other never add up to the live line’s color', () => {
    for (const color of SERIES_COLORS) expect(savedLineColor(color)).toMatch(/^#[0-9a-f]{6}$/);
  });

  // The worst of the ten colors is protanopia's red, on the page and against its live line
  it.each(Object.keys(VISION))('stays apart from the page and from its live line for %s', (kind) => {
    for (const color of SERIES_COLORS) {
      expect(contrast(savedLineColor(color), PAGE, VISION[kind])).toBeGreaterThan(2.1);
      expect(contrast(color, savedLineColor(color), VISION[kind])).toBeGreaterThan(1.8);
    }
  });
});

describe('badgeTimes', () => {
  const view = { min: 1_000_000, max: 1_120_000, width: 1_200 }; // 10 px a second
  const px = (ms: number, { min, max, width } = view) => (ms / (max - min)) * width;

  it('repeats a line’s badge every 170 to 256 px, however far in the view is zoomed', () => {
    for (const zoom of [1, 1.3, 1.7, 2.2, 40]) {
      const zoomed = { ...view, max: view.min + (view.max - view.min) / zoom };
      const times = badgeTimes(zoomed, 0);
      const gaps = times.slice(1).map((t, i) => px(t - times[i], zoomed));

      expect(times.length).toBeGreaterThan(2);
      for (const gap of gaps) {
        expect(gap).toBeGreaterThan(170);
        expect(gap).toBeLessThanOrEqual(256);
      }
    }
  });

  it('puts each saved graph’s badges in columns of their own, so those of close lines never cover each other', () => {
    const all = Array.from({ length: 2 * BADGE_COLUMNS }, (_, slot) => badgeTimes(view, slot))
      .flat()
      .sort((a, b) => a - b);
    const gaps = all.slice(1).map((t, i) => px(t - all[i]));

    // A badge is 16 px wide, give or take
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(16);
  });

  it('stays on the same times as the view pans, so badges move with their lines', () => {
    const panned = { ...view, min: view.min + 30_000, max: view.max + 30_000 };
    const shared = (times: number[]) => times.filter((t) => t >= panned.min && t <= view.max);

    expect(shared(badgeTimes(panned, 2))).toEqual(shared(badgeTimes(view, 2)));
  });

  it('puts every saved graph’s badge in view however narrow the plot', () => {
    const phone = { ...view, width: 260 };
    for (let slot = 0; slot < BADGE_COLUMNS; slot++) expect(badgeTimes(phone, slot).length).toBeGreaterThan(0);
  });

  it('has none in a plot with no width', () => {
    expect(badgeTimes({ ...view, width: 0 }, 0)).toEqual([]);
  });
});

describe('isTooBusyToDash', () => {
  const pxPer = { x: 1, y: 1 };
  const zigzag = (height: number) => Array.from({ length: 100 }, (_, x) => ({ x, y: x % 2 ? height : 0 }));

  it('dashes a line that moves gently across the plot', () => {
    expect(isTooBusyToDash(zigzag(1), pxPer)).toBe(false);
  });

  it('does not dash one that swings many pixels in each pixel across, where a dash reads as speckle and hides peaks', () => {
    expect(isTooBusyToDash(zigzag(20), pxPer)).toBe(true);
  });

  it('goes by pixels, not by data units', () => {
    expect(isTooBusyToDash(zigzag(20), { x: 1, y: 0.05 })).toBe(false);
  });

  it('dashes a line of one point or none', () => {
    expect(isTooBusyToDash([], pxPer)).toBe(false);
    expect(isTooBusyToDash([{ x: 1, y: 2 }], pxPer)).toBe(false);
  });
});
