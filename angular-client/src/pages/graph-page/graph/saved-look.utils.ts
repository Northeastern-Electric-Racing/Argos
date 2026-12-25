import Theme from 'src/services/theme.service';
import { GraphData } from 'src/utils/types.utils';

/**
 * How a saved graph's lines are told from other saved graphs' lines of the same topics. Color already says which topic
 * a line is, so nothing here uses it: a look reads the same in any color, and with any color vision.
 */
export type SavedLook = {
  /** Its index among the saved graphs, which decides the rest. */
  slot: number;
  /** Unique up to 26 saved graphs; drawn on the lines and in the legend. */
  letter: string;
  /** The outline drawn round the letter. */
  badge: BadgeShape;
  /** The line's dash pattern in px (setLineDash); empty for a solid line. */
  dash: number[];
};

/** Badge outlines as SVG paths about their centre, in px: one source for the canvas and the legend's <svg>. */
export const BADGE_PATHS = {
  circle: 'M7.5 0A7.5 7.5 0 1 1 -7.5 0A7.5 7.5 0 1 1 7.5 0Z',
  square: 'M-7 -7H7V7H-7Z',
  triangle: 'M0 -10.5L10 7H-10Z',
  diamond: 'M0 -9.5L9.5 0L0 9.5L-9.5 0Z',
  hexagon: 'M-9.5 0L-4.75 -7.5H4.75L9.5 0L4.75 7.5H-4.75Z'
} as const;
export type BadgeShape = keyof typeof BADGE_PATHS;

/** How far below its badge's centre a letter sits: in the wide part of a triangle. */
export const letterOffset = (badge: BadgeShape): number => (badge === 'triangle' ? 2 : 0.5);

const LOOKS: Pick<SavedLook, 'badge' | 'dash'>[] = [
  { badge: 'circle', dash: [] },
  { badge: 'square', dash: [7, 5] },
  { badge: 'triangle', dash: [2, 3] },
  { badge: 'diamond', dash: [12, 4, 2, 4] },
  { badge: 'hexagon', dash: [18, 5] }
];

/** The look of the saved graph at index `slot`. Past five, shapes and dashes come round again under new letters. */
export function savedLook(slot: number): SavedLook {
  return { slot, letter: String.fromCharCode(65 + (slot % 26)), ...LOOKS[slot % LOOKS.length] };
}

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/**
 * A saved line's color: its live line's at 60% over the page. Blended here rather than drawn translucent, or several
 * saved lines on top of each other would add up to the live line's color and hide it.
 */
export function savedLineColor(liveColor: string): string {
  const page = channels(Theme.page);
  const mixed = channels(liveColor).map((v, i) => Math.round(0.6 * v + 0.4 * page[i]));
  return '#' + mixed.map((v) => v.toString(16).padStart(2, '0')).join('');
}

/** The most px between a line's badges. */
const BADGE_SPACING_PX = 256;
/** The columns a badge spacing is split into, one per saved graph; a second five go halfway between the first. */
export const BADGE_COLUMNS = LOOKS.length;

/**
 * The times at which the saved graph at index `slot` has a badge, in a plot `width` px wide showing [min, max]: every so
 * many ms, a power of two or half as much again, so a pan keeps them. Each saved graph has its own columns.
 */
export function badgeTimes({ min, max, width }: { min: number; max: number; width: number }, slot: number): number[] {
  const most = (Math.min(BADGE_SPACING_PX, width) / width) * (max - min);
  const power = 2 ** Math.floor(Math.log2(most));
  const step = 1.5 * power <= most ? 1.5 * power : power;
  const column = (slot % BADGE_COLUMNS) + (Math.floor(slot / BADGE_COLUMNS) % 2) / 2;
  const phase = (column / BADGE_COLUMNS) * step;
  const times: number[] = [];
  for (let t = Math.ceil((min - phase) / step) * step + phase; t <= max; t += step) times.push(t);
  return times;
}

/** How many times longer than it is wide a line may be and still be dashed. */
const DASH_MAX_STRETCH = 10;

/**
 * Whether a line, as drawn, goes up and down too much to dash: over DASH_MAX_STRETCH px of line for each px across.
 * There a dash reads as speckle, takes the peaks out of the line, and costs many times a solid line's drawing.
 */
export function isTooBusyToDash(points: readonly GraphData[], pxPer: { x: number; y: number }): boolean {
  if (points.length < 2) return false;
  const most = DASH_MAX_STRETCH * (points[points.length - 1].x - points[0].x) * pxPer.x;
  let length = 0;
  for (let i = 1; i < points.length && length <= most; i++) {
    length += Math.hypot((points[i].x - points[i - 1].x) * pxPer.x, (points[i].y - points[i - 1].y) * pxPer.y);
  }
  return length > most;
}

const KEY_FONT = "bold 12px 'Roboto', sans-serif";
const KEY_ROW_PX = 26;

/**
 * A key to the saved graphs for an image `width` px wide, which leaves the page's legend behind: each one's badge and
 * name, in as many rows as they need. `draw` paints it at the context's origin.
 */
export function savedKey(ctx: CanvasRenderingContext2D, graphs: readonly { slot: number; name: string }[], width: number) {
  ctx.font = KEY_FONT;
  let x = 0;
  let row = 0;
  const entries = graphs.map(({ slot, name }) => {
    const entryWidth = ctx.measureText(name).width + 48;
    if (x > 0 && x + entryWidth > width) {
      x = 0;
      row++;
    }
    const entry = { look: savedLook(slot), name, x: x + 18, y: (row + 0.5) * KEY_ROW_PX };
    x += entryWidth;
    return entry;
  });
  return {
    height: entries.length ? (row + 1) * KEY_ROW_PX : 0,
    draw(): void {
      for (const { look, name, x, y } of entries) {
        drawBadge(ctx, look, Theme.fgMuted, x, y);
        ctx.font = KEY_FONT;
        ctx.textBaseline = 'middle';
        ctx.fillStyle = Theme.fg;
        ctx.fillText(name, x + 16, y);
      }
    }
  };
}

/** Draws a look's badge at a point: its letter in a page-colored shape, edged in `color`. */
export function drawBadge(ctx: CanvasRenderingContext2D, look: SavedLook, color: string, x: number, y: number): void {
  const outline = new Path2D(BADGE_PATHS[look.badge]);
  ctx.save();
  ctx.translate(x, y);
  ctx.setLineDash([]);
  ctx.fillStyle = Theme.page;
  ctx.fill(outline);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = color;
  ctx.stroke(outline);
  ctx.fillStyle = Theme.fg;
  ctx.font = "bold 10px 'Roboto', sans-serif";
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(look.letter, 0, letterOffset(look.badge));
  ctx.restore();
}
