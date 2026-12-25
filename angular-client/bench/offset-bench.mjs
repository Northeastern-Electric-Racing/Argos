// Lines up pairs of Runs with the saved graph's offset controls (#1136) and scores the result: how far off the two
// launches end up, and what it took. Prints one JSON object; progress goes to stderr.
//
//   node bench/offset-bench.mjs <url> [--seeds=<n>] [--headed]
//
// <url> is the client's origin. Every seed is another pair of Runs, launched 3 to 17 s apart (see two-runs.utils.ts),
// lined up on a fresh page by each method, with real mouse and keyboard input on the page's own controls:
//   buttons   clicks the nudge button that leaves the smallest gap, over and over
//   keys      the same with the arrow keys
//   typed     reads the gap, types it in the field, and corrects it once zoomed in
//   keyboard  no mouse at all: tabs to the controls and uses the arrow keys, without zooming in
// All but the last line up the whole Run first, then drag-zoom to 6 s around the launch and finish there.
//
// The simulated user only sees pixels: it finds the launch, where the green line leaves its idle level for good, on the
// live canvas and on the saved one, and reads the gap off the time axis. It is done when the saved line is hidden under the live line
// (HIDDEN_PX), so no better than an eye could judge, though it never misjudges or tires as one would. The true gap is
// read only after the controls are done with, to score the result. klmSeconds is an estimate of a practised person's
// time by the Keystroke-Level Model, not a measurement.
//
// Then, on one page, it checks that the graph's gestures and the nudges leave each other alone, and that the saved
// graph's points and picture are what they were once the offset is reset.
import { launch, openBench } from './browser.mjs';

const args = process.argv.slice(2);
const origin = new URL(args.find((arg) => !arg.startsWith('--')) ?? 'http://localhost:4214').origin;
const headed = args.includes('--headed');
const seeds = Number(args.find((arg) => arg.startsWith('--seeds='))?.split('=')[1] ?? 8);

/** Half the live line's 3 px width: closer than this, the 1 px saved line is under it. */
const HIDDEN_PX = 1.5;
/** How far a line must climb off its idle level to be seen to: past the messy Run's noise. */
const CLIMB_PX = 14;
const BUTTONS = [10_000, 1_000, 100, 10].flatMap((ms) => [
  { ms, name: `+${ms / 1000} s` },
  { ms: -ms, name: `−${ms / 1000} s` }
]);
const KEYS = [
  { ms: 1_000, name: 'Shift+ArrowRight' },
  { ms: 100, name: 'ArrowRight' },
  { ms: 10, name: 'ArrowUp' },
  { ms: -1_000, name: 'Shift+ArrowLeft' },
  { ms: -100, name: 'ArrowLeft' },
  { ms: -10, name: 'ArrowDown' }
];
/** Keystroke-Level Model times, in seconds (Card, Moran and Newell). */
const KLM = { think: 1.35, point: 1.1, click: 0.2, key: 0.28, switchHands: 0.4 };

/**
 * In the page: the x (CSS px) of the launch on each canvas, by eye: where the green line leaves its idle level for good.
 * That is CLIMB_PX up, and still up 30 px on, which a one-sample spike isn't.
 */
function findLaunches(climbPx) {
  const { left, right } = window.overlayBench.xAxis();
  const launchOn = (selector, lineWidth) => {
    const canvas = document.querySelector(`graph ${selector}`);
    const scale = canvas.width / canvas.clientWidth;
    const start = Math.round(left * scale);
    // Within the plot: the legend's green dot is below it
    const [width, height] = [Math.round((right - left) * scale), Math.round(canvas.height * 0.88)];
    const { data } = canvas.getContext('2d').getImageData(start, 0, width, height);
    const isGreen = (x, y) => {
      const i = 4 * (y * width + x);
      return data[i + 3] > 60 && data[i] < 60 && data[i + 1] > 180 && data[i + 2] > 90 && data[i + 2] < 200;
    };
    // How high the line reaches in each column, from the top; null where it isn't drawn
    const tops = Array.from({ length: width }, (_, x) => {
      for (let y = 0; y < height; y++) if (isGreen(x, y)) return y;
      return null;
    });
    const first = tops.findIndex((top) => top !== null);
    const idle = tops.slice(first, first + 20 * scale).sort((a, b) => a - b)[Math.round(10 * scale)];
    const isUp = (top) => idle - top > climbPx * scale;
    // Columns where another line covers the green one, or a steep stretch is too faint, say nothing either way
    const staysUp = (x) => tops.slice(x, x + 30 * scale).every((top) => top === null || isUp(top));
    const launch = tops.findIndex((top, x) => top !== null && isUp(top) && staysUp(x));
    // The middle of the line, not its edge
    return launch < 0 ? null : left + launch / scale + lineWidth / 2;
  };
  return { live: launchOn('canvas:not([data-layer])', 3), saved: launchOn('canvas[data-layer="saved"]', 1) };
}

const settle = (page) =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
const xAxis = (page) => page.evaluate(() => window.overlayBench.xAxis());
const field = (page) => page.getByRole('spinbutton', { name: 'Saved graph offset in seconds' });
const plot = (page) => page.locator('graph canvas:not([data-layer])');
const button = (page, name) => page.getByRole('button', { name });

/** A user at the page: real input, counted and timed by the Keystroke-Level Model. */
function createUser(page) {
  const tally = { clicks: 0, keys: 0, drags: 0, nudges: 0, klmSeconds: 0 };
  let device;
  let last;
  const act = (nextDevice, what, seconds) => {
    if (device && device !== nextDevice) tally.klmSeconds += KLM.switchHands;
    // Something else than the last time takes a thought, and with the mouse a move
    if (last !== what) tally.klmSeconds += KLM.think + (nextDevice === 'mouse' ? KLM.point : 0);
    tally.klmSeconds += seconds;
    device = nextDevice;
    last = what;
  };
  return {
    tally,
    async click(locator, name) {
      act('mouse', name, KLM.click);
      tally.clicks++;
      await locator.click();
    },
    async press(key) {
      act('keyboard', key, KLM.key * (key.includes('+') ? 2 : 1));
      tally.keys++;
      await page.keyboard.press(key);
    },
    async type(text) {
      act('keyboard', `type ${text}`, KLM.key * text.length);
      tally.keys += text.length;
      await page.keyboard.type(text);
    },
    async drag(from, to, y) {
      act('mouse', 'drag', KLM.click + KLM.point);
      tally.drags++;
      await page.mouse.move(from, y);
      await page.mouse.down();
      await page.mouse.move(to, y, { steps: 8 });
      await page.mouse.up();
    },
    /**
     * How much later (ms) the live launch is than the saved one, as seen; 0 once the saved line is under the live. And
     * how far earlier and later the saved launch can slide and still be well inside the plot.
     */
    async look() {
      await settle(page);
      const { live, saved } = await page.evaluate(findLaunches, CLIMB_PX);
      if (live === null || saved === null) throw new Error('no launch in view');
      const { min, max, left, right } = await xAxis(page);
      const ms = (px) => (px * (max - min)) / (right - left);
      const gap = Math.abs(live - saved) < HIDDEN_PX ? 0 : ms(live - saved);
      return { gap, room: { earlier: ms(saved - left - 25), later: ms(right - saved - 25) } };
    }
  };
}

/**
 * Nudges with whichever step leaves the smallest gap without losing sight of the launch, looking again after each,
 * until none helps.
 */
async function nudgeUntilLinedUp(user, steps, nudge) {
  for (let i = 0; i < 100; i++) {
    const { gap, room } = await user.look();
    const best = steps
      .filter(({ ms }) => ms > -room.earlier && ms < room.later)
      .reduce((a, b) => (Math.abs(gap - b.ms) < Math.abs(gap - a.ms) ? b : a));
    if (Math.abs(gap - best.ms) >= Math.abs(gap)) return;
    await nudge(best.name);
    user.tally.nudges++;
  }
  throw new Error('still nudging after 100 steps');
}

/** Drags a zoom box over 3 s either side of the live launch. */
async function zoomToLaunch(page, user) {
  const { live } = await page.evaluate(findLaunches, CLIMB_PX);
  const { min, max, left, right } = await xAxis(page);
  const box = await plot(page).boundingBox();
  const threeSeconds = (3_000 * (right - left)) / (max - min);
  const clamp = (x) => Math.min(right - 2, Math.max(left + 2, x));
  await user.drag(box.x + clamp(live - threeSeconds), box.x + clamp(live + threeSeconds), box.y + box.height / 2);
  await settle(page);
}

const methods = {
  buttons: async (page, user) => () => nudgeUntilLinedUp(user, BUTTONS, (name) => user.click(button(page, name), name)),
  keys: async (page, user) => {
    // Puts focus on the graph, where the arrow keys then work, also after the drag-zoom
    await user.click(plot(page), 'graph');
    return () => nudgeUntilLinedUp(user, KEYS, (key) => user.press(key));
  },
  typed: async (page, user) => {
    let total = 0;
    return async () => {
      // Read to the 0.1 s the whole Run shows, then to the 0.01 s the zoomed view does
      const step = total === 0 ? 100 : 10;
      for (let i = 0; i < 5; i++) {
        const gap = Math.round((await user.look()).gap / step) * step;
        if (gap === 0) return;
        total += gap;
        await user.click(field(page), 'field');
        await user.type(String(total / 1000));
        await user.press('Enter');
        user.tally.nudges++;
      }
    };
  },
  keyboard: async (page, user) => {
    const inControls = () => document.activeElement?.closest('[aria-label="Saved graph offset"]') !== null;
    while (!(await page.evaluate(inControls))) await user.press('Tab');
    user.tally.tabs = user.tally.keys;
    return () => nudgeUntilLinedUp(user, KEYS, (key) => user.press(key));
  }
};

/** Lines up one pair of Runs, and scores it. */
async function trial(browser, method, runs, seed) {
  const url = new URL(`/overlay-bench?runs=${runs}&seed=${seed}`, origin);
  const { context, page } = await openBench(browser, url, { headed, name: `${method} ${runs} ${seed}` });
  await page.waitForTimeout(500); // the live data plotted so far
  const read = () => page.evaluate(() => [window.overlayBench.savedOffsetMs(), window.overlayBench.savedChecksum()]);
  const [, checksum] = await read();
  await page.evaluate(() => window.overlayBench.savedLayerStats(true));

  const user = createUser(page);
  const lineUp = await methods[method](page, user);
  await lineUp();
  const [wholeRun] = await read();
  const draws = await page.evaluate(() => window.overlayBench.savedLayerStats().drawMs.length);
  const nudges = user.tally.nudges;
  if (method !== 'keyboard') {
    await zoomToLaunch(page, user);
    await lineUp();
    await user.click(button(page, 'Reset Zoom'), 'Reset Zoom');
    await settle(page);
  }
  const [offset, checksumAfter] = await read();
  const shown = await field(page).getAttribute('aria-valuenow');
  const { answer, outOfLinePx } = await page.evaluate(() => ({
    answer: window.overlayBench.answerMs,
    outOfLinePx: window.overlayBench.savedLayerStats().misalignNowPx
  }));
  await context.close();
  return {
    apartMs: answer,
    offByWholeRunMs: wholeRun - answer,
    offByMs: offset - answer,
    ...user.tally,
    // At the whole Run, where only nudges redraw the saved graph
    redrawsPerNudge: nudges ? draws / nudges : null,
    shownAsSet: Math.round(Number(shown) * 1000) === offset,
    pointsUnchanged: checksumAfter === checksum,
    outOfLinePx
  };
}

/** Median and worst of the trials' numbers. */
function summarize(trials) {
  const spread = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
    return { median: Math.round(middle * 10) / 10, max: Math.round(sorted.at(-1) * 10) / 10 };
  };
  const of = (key) => spread(trials.map((t) => Math.abs(t[key] ?? 0)));
  return {
    trials: trials.length,
    apartMs: of('apartMs'),
    offByWholeRunMs: of('offByWholeRunMs'),
    offByMs: of('offByMs'),
    clicks: of('clicks'),
    keys: of('keys'),
    drags: of('drags'),
    klmSeconds: of('klmSeconds'),
    redrawsPerNudge: of('redrawsPerNudge'),
    outOfLinePx: of('outOfLinePx'),
    pointsUnchanged: trials.every((t) => t.pointsUnchanged),
    shownAsSet: trials.every((t) => t.shownAsSet)
  };
}

/** Whether the graph's gestures and the nudges leave each other alone, with real input. */
async function checkGestures(browser) {
  const { context, page } = await openBench(browser, new URL('/overlay-bench?runs=clean&seed=1', origin), {
    headed,
    name: 'gestures'
  });
  await page.waitForTimeout(500);
  const picture = () => page.locator('graph canvas[data-layer="saved"]').evaluate((canvas) => canvas.toDataURL());
  const state = async () => {
    await settle(page);
    return page.evaluate(() => ({
      ...window.overlayBench.xAxis(),
      offset: window.overlayBench.savedOffsetMs(),
      outOfLinePx: window.overlayBench.savedLayerStats().misalignNowPx
    }));
  };
  const box = await plot(page).boundingBox();
  const y = box.y + box.height / 2;
  const at = (fraction, { left, right }) => box.x + left + fraction * (right - left);
  const near = (a, b, view) => Math.abs(a - b) <= (2 * (view.max - view.min)) / (view.right - view.left);
  const checks = {};
  const check = (name, passed, after) => {
    checks[name] = passed && after.outOfLinePx <= 0.5;
  };
  const checksum = await page.evaluate(() => window.overlayBench.savedChecksum());
  const pictureBefore = await picture();
  const whole = await state();

  await field(page).click();
  await page.keyboard.type('5');
  await page.keyboard.press('Enter');
  check('a typed offset leaves the view alone', (await state()).min === whole.min, await state());

  await page.mouse.move(at(0.2, whole), y);
  await page.mouse.down();
  await page.mouse.move(at(0.5, whole), y, { steps: 8 });
  await page.mouse.up();
  const zoomed = await state();
  const span = whole.max - whole.min;
  const boxed = near(zoomed.min, whole.min + 0.2 * span, whole) && near(zoomed.max, whole.min + 0.5 * span, whole);
  check('a drag zooms to its box and keeps the offset', boxed && zoomed.offset === 5_000, zoomed);

  await page.keyboard.press('ArrowRight');
  const nudged = await state();
  check(
    'an arrow key right after a drag-zoom nudges, and leaves the zoom alone',
    nudged.offset === 5_100 && nudged.min === zoomed.min && nudged.max === zoomed.max,
    nudged
  );

  await page.keyboard.down('Shift');
  await page.mouse.move(at(0.5, zoomed), y);
  await page.mouse.down();
  await page.mouse.move(at(0.3, zoomed), y, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  const panned = await state();
  const sameSpan = near(panned.max - panned.min, zoomed.max - zoomed.min, zoomed);
  check('a shift-drag pans and keeps the offset', panned.min > zoomed.min && sameSpan && panned.offset === 5_100, panned);

  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -200);
  await page.keyboard.up('Control');
  const wheeled = await state();
  check(
    'ctrl-scroll zooms and keeps the offset',
    wheeled.max - wheeled.min < panned.max - panned.min && wheeled.offset === 5_100,
    wheeled
  );

  await page.mouse.move(at(0.3, wheeled), y);
  await page.mouse.down();
  await page.mouse.move(at(0.5, wheeled), y, { steps: 4 });
  await page.keyboard.press('ArrowRight');
  await page.mouse.move(at(0.7, wheeled), y, { steps: 4 });
  await page.mouse.up();
  const during = await state();
  const wheeledSpan = wheeled.max - wheeled.min;
  const boxedAgain =
    near(during.min, wheeled.min + 0.3 * wheeledSpan, wheeled) && near(during.max, wheeled.min + 0.7 * wheeledSpan, wheeled);
  check(
    'an arrow key in the middle of a drag nudges, and the drag still zooms',
    boxedAgain && during.offset === 5_200,
    during
  );

  await page.mouse.dblclick(at(0.6, during), y);
  const reset = await state();
  check('a double-click resets the zoom, not the offset', reset.min === whole.min && reset.offset === 5_200, reset);

  // A key held for a second: every repeat counts, and no more redraws than frames
  await page.evaluate(() => window.overlayBench.savedLayerStats(true));
  for (let i = 0; i < 30; i++) {
    await page.keyboard.down('ArrowRight');
    await page.waitForTimeout(33);
  }
  await page.keyboard.up('ArrowRight');
  const held = await state();
  const redraws = await page.evaluate(() => window.overlayBench.savedLayerStats().drawMs.length);
  check(
    '30 repeats of a held key move it by exactly 30 nudges, in at most 30 redraws',
    held.offset === 8_200 && redraws <= 30,
    held
  );

  await button(page, 'Reset Offset').click();
  const back = await state();
  check('Reset Offset puts it back', back.offset === 0, back);
  checks['the saved graph is drawn pixel for pixel as it was'] = (await picture()) === pictureBefore;
  checks["the saved graph's points are what they were"] =
    (await page.evaluate(() => window.overlayBench.savedChecksum())) === checksum;
  await context.close();
  return checks;
}

const browser = await launch({ headed });
const output = { url: origin, hiddenPx: HIDDEN_PX, lineUps: {}, checks: {} };
try {
  for (const runs of ['clean', 'messy']) {
    for (const method of Object.keys(methods)) {
      const trials = [];
      for (let seed = 1; seed <= seeds; seed++) trials.push(await trial(browser, method, runs, seed));
      output.lineUps[`${runs} ${method}`] = { ...summarize(trials), each: trials };
    }
  }
  output.checks = await checkGestures(browser);
} finally {
  await browser.close();
}
console.log(JSON.stringify(output, null, 2));
