/** A range of values or times. */
export type Extent = { min: number; max: number };

/** What the saved lines are held to: the live chart's plot area and height (CSS px on its canvas) and its ranges. */
export type PlotView = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  height: number;
  dpr: number;
  /** The x range shown, in the saved graph's own times. */
  x: Extent;
  /** The range of each y-axis a saved line is on. */
  y: ReadonlyMap<string, Extent>;
  /** The saved lines' axes and colors, as one string: a picture of others can't stand in for this view's. */
  look: string;
};

/**
 * The saved lines drawn at one scale, as a row of tiles `tileWidth` px wide. Tile 0 starts at the saved time `start`,
 * tile 1 a tile's width of time later, and so on; which tiles are drawn is up to the saved chart.
 */
export type Picture = Omit<PlotView, 'left' | 'right' | 'x'> & { start: number; msPerPx: number; tileWidth: number };

/** How a picture lands on a view: its scale, the y (CSS px) its top moves to, and whether that is a slide alone. */
export type Fit = { scaleX: number; scaleY: number; y: number; exact: boolean };

/** A tile's widest. Drawing one has to fit beside a live frame, even without a GPU, so it is a small part of the plot. */
export const MAX_TILE_WIDTH_PX = 160;
/** A tile is at most this share of the plot's width, so the time it covers is at most this share of the window. */
export const MAX_TILE_SHARE = 1 / 6;
/** How far a picture may be stretched, either way, until it is redrawn: past this its lines look too thick or thin. */
const MAX_STRETCH = 2;
/** Differences under this many px across the plot are rounding, not a new scale. */
const SAME_PX = 0.05;

/** A move along y: a px is scaled about the canvas's top, then moved by y. */
type Stretch = { scale: number; y: number };
const UNMOVED: Stretch = { scale: 1, y: 0 };

/** The widest tile for a plot, in CSS px, that is also a whole number of device pixels, so tiles meet without a seam. */
export function tileWidthFor(plotWidth: number, dpr: number): number {
  const widest = Math.max(1, Math.floor(Math.min(MAX_TILE_WIDTH_PX, plotWidth * MAX_TILE_SHARE)));
  for (let width = widest; width > 0; width--) {
    if (Math.abs(width * dpr - Math.round(width * dpr)) < 0.01) return width;
  }
  return widest;
}

const msPerPxOf = ({ left, right, x }: PlotView) => (x.max - x.min) / (right - left);

/** The plot's left and right edges, out to whole device pixels: the box tiles are clipped to. */
export function clipOf({ left, right, dpr }: PlotView): { left: number; right: number } {
  return { left: Math.floor(left * dpr) / dpr, right: Math.ceil(right * dpr) / dpr };
}

/** An undrawn picture at a view's scale, tile 0 starting at the plot's left edge, on a whole device pixel. */
export function startPicture(view: PlotView): Picture {
  const { left, right, top, bottom, height, dpr, x, y, look } = view;
  const msPerPx = msPerPxOf(view);
  const start = x.min + (clipOf(view).left - left) * msPerPx;
  return { top, bottom, height, dpr, y, look, msPerPx, start, tileWidth: tileWidthFor(right - left, dpr) };
}

/** The saved times a tile covers. */
export function tileTimes({ start, msPerPx, tileWidth }: Picture, index: number): Extent {
  const span = tileWidth * msPerPx;
  return { min: start + index * span, max: start + (index + 1) * span };
}

/**
 * How to move a picture so that every saved point lands where the view has it, or undefined when it must be redrawn.
 * Both scales are linear, so this is exact: a slide along x while the scale holds, and otherwise a stretch (an axis's
 * range changed), which only makes the lines a little thicker or thinner until they are redrawn.
 */
export function fitPicture(picture: Picture, view: PlotView): Fit | undefined {
  if (picture.dpr !== view.dpr || picture.height !== view.height || picture.look !== view.look) return undefined;
  /** How far apart (px) two stretches would put the picture's plot area. */
  const apart = (a: Stretch, b: Stretch) =>
    Math.max(...[picture.top, picture.bottom].map((px) => Math.abs((a.scale - b.scale) * px + a.y - b.y)));
  let vertical: Stretch | undefined;
  for (const [id, { min, max }] of view.y) {
    const drawn = picture.y.get(id);
    if (!drawn) return undefined;
    const pxOf = (value: number) => view.bottom - ((value - min) / (max - min)) * (view.bottom - view.top);
    const scale = (pxOf(drawn.min) - pxOf(drawn.max)) / (picture.bottom - picture.top);
    const stretch = { scale, y: pxOf(drawn.max) - scale * picture.top };
    // One stretch moves the whole picture, so every axis has to need the same one
    if (vertical && !(apart(stretch, vertical) <= SAME_PX)) return undefined;
    vertical ??= stretch;
  }
  const { scale: scaleY, y } = vertical ?? UNMOVED;
  const scaleX = picture.msPerPx / msPerPxOf(view);
  const inReach = (scale: number) => scale >= 1 / MAX_STRETCH && scale <= MAX_STRETCH;
  if (!inReach(scaleX) || !inReach(scaleY)) return undefined;
  const slidOnly =
    Math.abs(scaleX - 1) * (view.right - view.left) <= SAME_PX && apart({ scale: scaleY, y }, UNMOVED) <= SAME_PX;
  return slidOnly ? { scaleX: 1, scaleY: 1, y: 0, exact: true } : { scaleX, scaleY, y, exact: false };
}

/**
 * The x (CSS px on the live canvas) of a tile's left edge. A picture that only slides moves by whole device pixels,
 * which keeps its lines sharp and its tiles side by side, and each point within half a device pixel of its time.
 */
export function placeTile(picture: Picture, fit: Fit, view: PlotView, index: number): number {
  const x = view.left + (picture.start - view.x.min) / msPerPxOf(view) + index * picture.tileWidth * fit.scaleX;
  if (!fit.exact) return x;
  const first = Math.round((view.left + (picture.start - view.x.min) / picture.msPerPx) * view.dpr);
  return (first + Math.round(index * picture.tileWidth * view.dpr)) / view.dpr;
}

/** The first and last tiles of a picture that show in a view. */
export function tilesInView(picture: Picture, fit: Fit, view: PlotView): { first: number; last: number } {
  const clip = clipOf(view);
  const start = placeTile(picture, fit, view, 0);
  const width = picture.tileWidth * fit.scaleX;
  // A hair's overlap with the plot's edge is rounding, not a tile in view
  const hair = 1e-6;
  return {
    first: Math.floor((clip.left - start) / width + hair),
    last: Math.ceil((clip.right - start) / width - hair) - 1
  };
}
