// The "Match Points" benchmark (#1134): lines two Runs that don't match up by clicking a point on each graph, as a
// person would, and measures how far off they end up, what it took and what it cost. Prints one JSON object.
//
//   node bench/match-points-bench.mjs <url> [--seeds=8] [--aim=2] [--headed]
//
// Everything goes through the page's own buttons and real mouse input. The scripted user finds each launch in a
// screenshot: where the saved brake's line leaves where it stood and stays away, then where the live line the page
// lights up does (every topic but two moves at the launch, and any will do). They aim with a standard error of --aim
// px, move up or down off a line that doesn't move there, and read the result off the page. Only then is the page
// asked for the true shift, to score with. That also tells when the user looked in the wrong place, which is not the
// page's doing: a match whose launches were seen over 5 px too far apart or too close counts as misread, listed apart.
//   view: full, all 20 minutes; zoomed, a drag-zoom to the first 2.5 minutes; close, a drag-zoom to about 12 s around
//     each launch, by drag and double-click between the two clicks.
//   pick: snap, a plain click; exact, an Alt-click, which takes the time under the pointer.
// drag is not measured, as nothing here drags the saved graph: it is worked out for one drag along the same view,
// which can only end on a whole pixel, by a perfect hand (best) and by one with the same error (aimed).
import { framesFromTrace, launchBrowser, openBench } from './bench-page.mjs';

const args = process.argv.slice(2);
const target = args.find((arg) => !arg.startsWith('--')) ?? 'http://localhost:4212';
const benchUrl = new URL('/overlay-bench', target);
const option = (name, otherwise) => Number(args.find((arg) => arg.startsWith(`--${name}=`))?.split('=')[1] ?? otherwise);
const seeds = option('seeds', 8);
const AIM_ERROR_PX = option('aim', 2);
const headed = args.includes('--headed');
const PACING_MS = 10_000;
/** A launch pair seen this much wider or closer than it is was misread. */
const MISREAD_PX = 5;
/** SERIES_COLORS, in topic order (RUN_TOPICS). */
const COLORS = [
  [0, 143, 251],
  [0, 227, 150],
  [254, 176, 25],
  [255, 69, 96],
  [155, 135, 245],
  [0, 217, 233],
  [255, 102, 195],
  [199, 244, 100],
  [248, 102, 36],
  [165, 151, 139]
];
const BRAKE = 2;
/** Motor temperature and steering, which don't change at a launch. */
const STEADY_TOPICS = [6, 7];

/** Repeatable normal errors, so a rerun aims the same. */
function aimer(seed) {
  let state = seed * 7919 + 1;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state + 0.5) / 2 ** 32;
  };
  return () => AIM_ERROR_PX * Math.sqrt(-2 * Math.log(next())) * Math.cos(2 * Math.PI * next());
}

/**
 * In a blank page: where a launch is in a screenshot of the graph, in CSS pixels from its left and top, or null if it
 * can't be seen. On the saved graph, the brake's (thin and faint); on the live one, that of the line lit up.
 */
async function findLaunch({ png, scale, saved, steadyPx, colors, brake }) {
  const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
  const { width, height } = image;
  const context = new OffscreenCanvas(width, height).getContext('2d');
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, width, height);
  // Above the legend, whose dots are the same colors
  const bottom = height - 80 * scale;
  const rowsOf = (isLine) => {
    const rows = Array.from({ length: width }, () => []);
    for (let y = 0; y < bottom; y++) {
      for (let x = 0; x < width; x++) {
        const i = 4 * (y * width + x);
        if (isLine(data[i], data[i + 1], data[i + 2])) rows[x].push(y);
      }
    }
    return rows;
  };
  const like = (color, off) => (red, green, blue) =>
    Math.abs(red - color[0]) < off && Math.abs(green - color[1]) < off && Math.abs(blue - color[2]) < off;
  const size = (rows) => rows.reduce((sum, ys) => sum + ys.length, 0);
  // Saved lines are at 60% over the dark page, which no dimmed or lit live line comes near
  const faint = (color) => color.map((value) => 0.6 * value + 0.4 * 16);
  const rows = saved
    ? rowsOf(like(faint(colors[brake]), 28))
    : colors.map((color) => rowsOf(like(color, 30))).sort((a, b) => size(b) - size(a))[0];

  // Where it stood: its level over the first 20 px it is seen in
  const seen = rows.flatMap((ys, x) => (ys.length ? [x] : []));
  if (seen.length < 50) return null;
  const first = seen.slice(0, 20 * scale).map((x) => rows[x]);
  const middleOf = (values) => values.sort((a, b) => a - b)[values.length >> 1];
  const margin = 6 * scale;
  const top = middleOf(first.map((ys) => ys[0])) - margin;
  const base = middleOf(first.map((ys) => ys[ys.length - 1])) + margin;
  const steady = Math.max(3, Math.round(steadyPx * scale));
  const stands = rows.map((ys) => ys.some((y) => y >= top && y <= base));
  // Clear of there; well clear on the live graph, whose saved trace can cover all but the line's edges
  const clear = saved || steadyPx < 10 ? 0 : 15 * scale;
  const moved = rows.map((ys) => ys.filter((y) => y < top - clear || y > base + clear));
  const share = (columns, x) => columns.slice(x + 1, x + 1 + steady).filter(Boolean).length / steady;
  const away = moved.map((ys) => ys.length > 0);
  // Saved: the last column it stands in before it is gone for a while, though other lines may hide it then. Live: the
  // first column it is elsewhere in for a while, though the saved trace may hide where it stood.
  const x = saved
    ? seen.find((at) => stands[at] && share(stands, at) <= 0.1 && share(away, at) > 0)
    : seen.find((at) => away[at] && share(away, at) >= 0.6 && share(stands, at) <= 0.2);
  if (x === undefined) return null;
  // Either can be a little early or late: on, or back, to where it really leaves
  let last = saved ? x : stands.lastIndexOf(true, x);
  if (saved) for (let next = x + 1; next <= last + 3 * scale; next++) if (stands[next]) last = next;
  const middle = (top + base) / 2;
  return {
    x: (x - last > steady ? x : last + 1) / scale,
    y: middle / scale,
    reach: (middleOf(moved.slice(x + 1, x + 1 + steady).flat()) - middle) / scale
  };
}

/** In a blank page: which of `colors` fills the dot marking a pick, in a screenshot around it, or -1. */
async function findMark({ png, colors }) {
  const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
  const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, image.width, image.height);
  const counts = colors.map(([red, green, blue]) => {
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (Math.abs(data[i] - red) + Math.abs(data[i + 1] - green) + Math.abs(data[i + 2] - blue) < 12) count++;
    }
    return count;
  });
  const most = Math.max(...counts);
  return most > 30 ? counts.indexOf(most) : -1;
}

const round = (value, digits = 0) => Math.round(value * 10 ** digits) / 10 ** digits;
function summary(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p) => round(sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)], 1);
  return { count: values.length, p50: at(0.5), p90: at(0.9), max: at(1) };
}

const browser = await launchBrowser(headed);
const eyes = await (await browser.newContext()).newPage();

/** A user of one page: what they see, do, and have done so far. */
function user(page, aim) {
  const graph = page.locator('graph canvas:not([data-layer])');
  const button = (name) => page.getByRole('button', { name, exact: true });
  const did = { clicks: 0, drags: 0, doubleClicks: 0 };
  const box = () => graph.boundingBox();
  return {
    did,
    box,
    async press(name) {
      did.clicks++;
      await button(name).click();
    },
    /** Finds the launch on the saved or live graph, in page coordinates. */
    async look(which, steadyPx) {
      await page.waitForTimeout(150);
      const png = (await graph.screenshot()).toString('base64');
      const scale = await page.evaluate(() => devicePixelRatio);
      const saved = which === 'saved';
      const seen = await eyes.evaluate(findLaunch, { png, scale, saved, steadyPx, colors: COLORS, brake: BRAKE });
      const { x, y } = await box();
      return seen && { x: x + seen.x, y: y + seen.y, reach: seen.reach };
    },
    async click(at, which, exact) {
      did.clicks++;
      const x = Math.round(at.x + aim());
      await page.mouse.move(x - 40, at.y, { steps: 3 });
      // Partway up the step at first; elsewhere on it if that marks a line that doesn't move at the launch
      for (const part of which === 'saved' ? [0.5, 0.25, 0.75, 0.9, 0.1] : [0.5]) {
        const y = Math.round(at.y + part * at.reach + aim());
        await page.mouse.move(x, y, { steps: 5 });
        if (which === 'live' || !STEADY_TOPICS.includes(await this.marked(x))) break;
      }
      if (exact) await page.keyboard.down('Alt');
      await page.mouse.down();
      await page.mouse.up();
      if (exact) await page.keyboard.up('Alt');
      await page.waitForTimeout(100);
    },
    /** The topic the page marks at `x` as what a click would pick. */
    async marked(x) {
      await page.waitForTimeout(80);
      const { y, height } = await box();
      const png = await page.screenshot({ clip: { x: x - 20, y, width: 40, height: height - 80 } });
      return eyes.evaluate(findMark, { png: png.toString('base64'), colors: COLORS });
    },
    async zoom(from, to) {
      did.drags++;
      const { y, height } = await box();
      const middle = y + height / 2;
      await page.mouse.move(from, middle);
      await page.mouse.down();
      await page.mouse.move((from + to) / 2, middle, { steps: 3 });
      await page.mouse.move(to, middle, { steps: 3 });
      await page.mouse.up();
      await page.waitForTimeout(100);
    },
    async resetZoom() {
      did.doubleClicks++;
      const { x, y, width, height } = await box();
      await page.mouse.dblclick(x + width / 2, y + height * 0.05);
      await page.waitForTimeout(100);
    },
    /** The shift the page says the saved graph has, in ms. */
    async readShift() {
      const text = (await page.getByRole('status').textContent()).trim();
      const [, minutes = 0, seconds, way] = /moved (?:(\d+) min )?([\d.]+) s (later|earlier)/.exec(text) ?? [];
      return seconds === undefined ? null : (way === 'later' ? 1 : -1) * (minutes * 60_000 + seconds * 1000);
    }
  };
}

const VIEWS = {
  full: { spanMs: 1_200_000, steadyPx: 3 },
  zoomed: { spanMs: 150_000, steadyPx: 25 }
};

/**
 * One match from the page's present zoom: the shift it ends at, and how far apart (px) the launches were seen at first.
 * No shift when a launch couldn't be seen, or the page took no match.
 */
async function match(someone, view, exact) {
  const { steadyPx } = VIEWS[view === 'full' ? 'full' : 'zoomed'];
  const seen = [];
  await someone.press('Match Points');
  for (const which of ['saved', 'live']) {
    let at = await someone.look(which, steadyPx);
    seen.push(at?.x);
    if (at && view === 'close') {
      // 55 px either side of it at 2.5 minutes: about 12 s
      await someone.zoom(at.x - 55, at.x + 55);
      at = await someone.look(which, 250);
    }
    if (!at) {
      await someone.press('Cancel Match');
      return {};
    }
    await someone.click(at, which, exact);
    // Close up, back out to find the live launch; the zoom to 2.5 minutes went with it
    if (view === 'close' && which === 'saved') {
      await someone.resetZoom();
      await zoomIn(someone);
    }
  }
  // A click with no live data under it leaves the page asking again
  const shift = await someone.readShift();
  if (shift === null) await someone.press('Cancel Match');
  return { shift, seenPx: seen[1] - seen[0] };
}

/** Drag-zooms from all 20 minutes to the first 2.5. */
async function zoomIn(someone) {
  const { x, width } = await someone.box();
  await someone.zoom(x + 45, x + 45 + (width - 80) / 8);
}

/** Every pair of Runs, matched in every view by both kinds of click. */
async function accuracy(runs, views) {
  const errors = {};
  const costs = { savedRedraws: [], savedDrawMs: [] };
  const taken = {};
  const misread = [];
  let changed = 0;
  let missed = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    // At 2x, as on a Mac, where a 1 px line always has solid pixels to see; nothing here is timed but the redraws
    const page = await openBench(browser, benchUrl, { saved: 1, runs, seed }, headed, `${runs} ${seed}`, 2);
    const before = await page.evaluate(() => window.overlayBench.savedDigest());
    const someone = user(page, aimer(seed));
    const { width } = await someone.box();
    // The plot is the canvas less its y-axis and padding; zoomed, it shows what zoomIn drags across
    const fullMsPerPx = VIEWS.full.spanMs / (width - 74);
    const zoomedMsPerPx = (fullMsPerPx * (width - 80)) / 8 / (width - 74);
    for (const view of views) {
      for (const pick of ['snap', 'exact']) {
        Object.assign(someone.did, { clicks: 0, drags: 0, doubleClicks: 0 });
        if (view !== 'full') await zoomIn(someone);
        await page.evaluate(() => window.overlayBench.savedLayerStats(true));
        const { shift = null, seenPx } = await match(someone, view, pick === 'exact');
        const stats = await page.evaluate(() => window.overlayBench.savedLayerStats());
        taken[view] ??= { ...someone.did };
        const trueShift = await page.evaluate(() => window.overlayBench.trueShiftMs);
        const readPx = seenPx - trueShift / (view === 'full' ? fullMsPerPx : zoomedMsPerPx);
        const offBy = round(shift - trueShift);
        console.error(
          `  ${view} ${pick}: ${shift === null ? 'missed' : `${offBy} ms off, read ${round(readPx, 1)} px off`}`
        );
        if (shift === null) missed++;
        else {
          if (Math.abs(readPx) > MISREAD_PX) misread.push({ seed, view, pick, readPx: round(readPx, 1), offByMs: offBy });
          else ((errors[view] ??= {})[pick] ??= []).push(Math.abs(offBy));
          // Close-up matching zooms between the clicks, and each zoom redraws the saved chart anyway
          if (view !== 'close') costs.savedRedraws.push(stats.drawMs.length);
          costs.savedDrawMs.push(stats.drawMs.at(-1));
          await someone.press('Reset Shift');
          await page.getByText('Saved graph not moved').waitFor({ timeout: 5_000 });
        }
        if (view !== 'full' || shift === null) await someone.resetZoom();
      }
    }
    if ((await page.evaluate(() => window.overlayBench.savedDigest())) !== before) changed++;
    await page.context().close();
  }
  const offBy = Object.fromEntries(
    Object.entries(errors).map(([view, picks]) => [
      view,
      Object.fromEntries(Object.entries(picks).map(([pick, values]) => [pick, summary(values)]))
    ])
  );
  return {
    offByMs: offBy,
    misread,
    missed,
    savedRedrawsPerMatch: summary(costs.savedRedraws),
    savedRedrawMs: summary(costs.savedDrawMs),
    inputPerMatch: taken,
    savedPointsChanged: changed
  };
}

/** What one drag of the saved graph along the time axis could do: it ends on a whole pixel. */
function dragModel() {
  const plotWidth = 1_334;
  return Object.fromEntries(
    Object.entries(VIEWS).map(([view, { spanMs }]) => {
      const msPerPx = spanMs / plotWidth;
      const errors = (aim) =>
        Array.from({ length: 1_000 }, (_, i) => {
          const wanted = ((i + 0.5) / 1_000) * 100;
          return Math.abs(Math.round(wanted + aim()) - wanted) * msPerPx;
        });
      return [view, { best: summary(errors(() => 0)), aimed: summary(errors(aimer(1))) }];
    })
  );
}

/** Frame pacing for PACING_MS of a moving pointer: hovering as usual, then matching over and over. */
async function pacing(runs, matching) {
  const page = await openBench(
    browser,
    benchUrl,
    { saved: 1, runs, seed: 1 },
    headed,
    `pacing ${matching ? 'match' : 'hover'}`
  );
  const someone = user(page, () => 0);
  await zoomIn(someone);
  const { x, y, width, height } = await someone.box();
  const place = (i) => [x + 60 + ((i * 7) % (width * 0.6)), y + height * (0.3 + 0.2 * Math.sin(i / 20))];
  await page.waitForTimeout(2_000);
  await page.evaluate(() => {
    const seen = { frames: [], longTasks: 0, clicks: [] };
    window.__pacing = seen;
    new PerformanceObserver((list) => (seen.longTasks += list.getEntries().length)).observe({ type: 'longtask' });
    addEventListener('click', () => seen.clicks.push(performance.now()), true);
    const frame = (time) => {
      seen.frames.push(time);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    window.overlayBench.savedLayerStats(true);
  });
  await browser.startTracing(page, { categories: ['disabled-by-default-devtools.timeline.frame', 'benchmark'] });
  const end = Date.now() + PACING_MS;
  let matches = 0;
  for (let i = 0; Date.now() < end; i++) {
    if (matching && i % 60 === 0) await page.getByRole('button', { name: 'Match Points' }).click();
    await page.mouse.move(...place(i));
    if (matching && i % 60 === 25) await page.mouse.click(...place(i));
    if (matching && i % 60 === 50) {
      // Over the live lines, which fill the left 80% of the view. Reset after, or the saved graph walks out of view
      await page.mouse.click(...place(i));
      matches++;
      await page.getByRole('button', { name: 'Reset Shift' }).click();
    }
    await page.waitForTimeout(12);
  }
  const frames = framesFromTrace(await browser.stopTracing(), PACING_MS / 1000);
  const result = await page.evaluate(() => {
    const { frames: times, longTasks, clicks } = window.__pacing;
    const intervals = times.slice(1).map((time, i) => time - times[i]);
    const after = clicks.map((at) =>
      Math.max(0, ...intervals.filter((_, i) => times[i + 1] > at && times[i + 1] < at + 250))
    );
    return { intervals, longTasks, after, redraws: window.overlayBench.savedLayerStats().drawMs.length };
  });
  await page.context().close();
  return {
    ...(matching ? { matches, savedRedrawsWithResets: result.redraws, worstFrameAfterClickMs: summary(result.after) } : {}),
    rafMs: summary(result.intervals),
    longTasks: result.longTasks,
    frames
  };
}

const output = { url: benchUrl.origin, headed, seeds, aimErrorPx: AIM_ERROR_PX };
try {
  output.clean = await accuracy('clean', ['full', 'zoomed', 'close']);
  // All 20 minutes of the messy lines are one solid block: nobody could find a launch in it
  output.messy = await accuracy('messy', ['zoomed', 'close']);
  output.drag = dragModel();
  output.pacing = { hover: await pacing('clean', false), matching: await pacing('clean', true) };
} finally {
  await browser.close();
}
console.log(JSON.stringify(output, null, 2));
