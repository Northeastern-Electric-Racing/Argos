// The benchmark for sliding the saved graph by dragging it (#1133), on two Runs whose launches don't line up
// (/overlay-bench?runs=launch and ?runs=messy). Prints one JSON object; progress goes to stderr.
//
//   node bench/drag-saved-graph.mjs <url> [--headed] [--trials=<n>] [--only=accuracy|gestures|smoothness]
//
// Everything goes through the page's own controls with real mouse and keyboard input. The simulated user finds each
// launch by reading the pixels of the two canvases, never the data; the Runs' true offset is only read to score where a
// drag ended up.
//
// accuracy  one drag from the saved launch to the live one, by the lane and by alt-drag on the plot, <n> times each
//           (12), put back in between. The pointer lands AIM_SD_PX (one standard deviation) off at each end, as a hand
//           would. errorMs is how far apart the launches end up; presses is how many times the user pressed the mouse.
//           Views: the first minute; all 20 minutes; and all 20 minutes, first zoomed in with a drag on the plot.
// gestures  what each gesture moved: the saved graph (its shift), the live graph (its launch on screen), or neither.
// smoothness  10 s of sweeping the pointer along the lane while live data plots (ten topics at 100 Hz): hovering, then
//           dragging, at full speed and with the CPU slowed SLOWDOWN times, for a lesser laptop. Frames as
//           overlay-bench.mjs counts them; savedLayer says how often the saved chart was redrawn, and at what cost.
import {
  framesFromTrace,
  launchBrowser,
  MEASURE_ARGS,
  openBench,
  startMeasure,
  stopMeasure,
  TRACE_CATEGORIES
} from './lib.mjs';

const args = process.argv.slice(2);
const target = args.find((arg) => !arg.startsWith('--')) ?? 'http://localhost:4203';
const trials = Number(args.find((arg) => arg.startsWith('--trials='))?.split('=')[1] ?? 12);
const only = args.find((arg) => arg.startsWith('--only='))?.split('=')[1];
const wants = (section) => only === undefined || only === section;
const headed = args.includes('--headed');
const benchUrl = new URL('/overlay-bench', target);

/** How far off a careful press or release lands, one standard deviation. */
const AIM_SD_PX = 2;
const SWEEP_MS = 10_000;
const SLOWDOWN = 4;
/** Pointer moves sent before the page has handled the first: enough for one every frame, as a real mouse gives. */
const MOVES_IN_FLIGHT = 4;
const SLIDER = { name: 'Saved graph shift' };

const VIEWS = [
  { name: '1 min', seconds: 60 },
  { name: '20 min', seconds: 1200 },
  { name: '20 min, zoomed first', seconds: 1200, zoomFirst: true }
];

/** A repeatable random number in 0..1 (mulberry32), so each run aims the same. */
function random(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const uniform = random(1133);
const aimError = () => AIM_SD_PX * Math.sqrt(-2 * Math.log(1 - uniform())) * Math.cos(2 * Math.PI * uniform());

/**
 * In the page: where a layer draws the launch, in px from the page's left, read off its canvas: where the current's line
 * (a step up at the launch) first gets over half its range from the level it starts at, in the middle of the stroke
 * that takes it there (the live lines are 3 px wide). Null while it isn't on screen.
 */
function launchOnScreen(layer) {
  const [r, g, b] = [0x00, 0xe3, 0x96]; // the second series' green
  const canvas = document.querySelector(
    layer === 'saved' ? 'graph canvas[data-layer="saved"]' : 'graph canvas:not([data-layer])'
  );
  const box = canvas.getBoundingClientRect();
  const plot = document.querySelector('[role="slider"]').getBoundingClientRect();
  const scale = canvas.width / box.width;
  // Less the bottom, where the legend has the same colours
  const height = Math.floor(canvas.height * 0.85);
  const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, height);
  const first = Math.ceil((plot.left - box.left) * scale) + 1;
  const last = Math.floor((plot.right - box.left) * scale) - 1;
  const columns = [];
  for (let x = first; x < last; x++) {
    let top = Infinity;
    let bottom = -Infinity;
    for (let y = 0; y < height; y++) {
      const i = 4 * (y * canvas.width + x);
      if (data[i + 3] < 60) continue;
      if (Math.abs(data[i] - r) + Math.abs(data[i + 1] - g) + Math.abs(data[i + 2] - b) > 60) continue;
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    if (top !== Infinity) columns.push({ x, top, bottom });
  }
  if (!columns.length) return null;
  const rest = (columns[0].top + columns[0].bottom) / 2;
  const range = rest - Math.min(...columns.map(({ top }) => top));
  if (range < 10 * scale) return null;
  const from = columns.findIndex(({ top }) => rest - top > range / 2);
  let to = from;
  while (columns[to + 1] && columns[to + 1].bottom - columns[to + 1].top > range / 2) to++;
  return box.left + ((columns[from].x + columns[to].x) / 2 + 0.5) / scale;
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const shiftMs = async (page) => Number(await page.getByRole('slider', SLIDER).getAttribute('aria-valuenow')) * 1000;
const onScreen = (page, layer) => page.evaluate(launchOnScreen, layer);

/** Where on the page to press: the lane's middle, and the plot's (its left edge and width are the lane's). */
async function places(page) {
  const lane = await page.getByRole('slider', SLIDER).boundingBox();
  const canvas = await page.locator('graph canvas:not([data-layer])').boundingBox();
  return { left: lane.x, width: lane.width, laneY: lane.y + lane.height / 2, plotY: canvas.y + canvas.height * 0.4 };
}

/** Presses at one point, moves to another at a hand's pace and releases, with a key held if given. */
async function drag(page, from, to, { key, button = 'left' } = {}) {
  if (key) await page.keyboard.down(key);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down({ button });
  for (let i = 1; i <= 25; i++) {
    await page.mouse.move(from.x + ((to.x - from.x) * i) / 25, from.y + ((to.y - from.y) * i) / 25);
    await pause(8);
  }
  await page.mouse.up({ button });
  if (key) await page.keyboard.up(key);
  await pause(150);
}

/** Clicks a toolbar button, if it isn't disabled. */
async function press(page, name) {
  const button = page.getByRole('button', { name });
  if (await button.isEnabled()) await button.click();
  await pause(150);
}

const round = (value) => Math.round(value * 10) / 10;
function spread(values) {
  const sorted = values.map(Math.abs).sort((a, b) => a - b);
  const at = (p) => round(sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]);
  return { median: at(0.5), p95: at(0.95), max: at(1) };
}

/** Opens two misaligned Runs and waits until the live launch, and a little after it, is on screen. */
async function openRuns(browser, name, params) {
  const { context, page } = await openBench(browser, benchUrl, { name, headed, params: { saved: 1, ...params } });
  const plotted = Date.now();
  await page.waitForFunction(launchOnScreen, 'live', { timeout: 60_000, polling: 500 });
  // The false start fades out of the running half-range once the launch is on screen
  await pause(Math.max(5_000, 20_000 - (Date.now() - plotted)));
  return { context, page };
}

async function accuracy(browser, runs, { name, seconds, zoomFirst }) {
  const { context, page } = await openRuns(browser, `accuracy: ${runs}, ${name}`, { runs, view: seconds });
  const trueMs = await page.evaluate(() => window.overlayBench.runOffsetMs);
  const { left, width, laneY, plotY } = await places(page);
  const setUp = async () => {
    if (!zoomFirst) return 0;
    // A drag on the plot from its left past both launches
    const launches = [await onScreen(page, 'saved'), await onScreen(page, 'live')];
    await drag(page, { x: left + 1, y: plotY }, { x: Math.max(...launches) + 20, y: plotY });
    return 1;
  };
  const drawing = () => page.evaluate(() => document.querySelector('graph canvas[data-layer="saved"]').toDataURL());
  const result = { trueMs, msPerPx: undefined, byLane: undefined, byPlot: undefined };
  for (const [by, y, key] of [
    ['byLane', laneY, undefined],
    ['byPlot', plotY, 'Alt']
  ]) {
    const errors = [];
    const travel = [];
    let presses = 0;
    let putBack = true;
    for (let trial = 0; trial < trials; trial++) {
      presses = (await setUp()) + 1;
      const saved = await onScreen(page, 'saved');
      const live = await onScreen(page, 'live');
      const before = await drawing();
      await drag(page, { x: saved + aimError(), y }, { x: live + aimError(), y }, { key });
      const shift = await shiftMs(page);
      errors.push(shift - trueMs);
      travel.push(live - saved);
      result.msPerPx ??= round(Math.abs(trueMs / (live - saved)));
      await press(page, 'Reset Shift');
      putBack &&= (await shiftMs(page)) === 0 && (await drawing()) === before;
      await press(page, 'Reset Zoom');
    }
    // putBack: after Reset Shift the saved canvas is the same, pixel for pixel, as before the drag
    result[by] = { trials, errorMs: spread(errors), presses, dragPx: spread(travel).median, putBack };
  }
  result.plotWidthPx = round(width);
  await context.close();
  return result;
}

async function gestures(browser) {
  const { context, page } = await openRuns(browser, 'gestures', { runs: 'launch' });
  const { left, width, laneY, plotY } = await places(page);
  const at = (share, y) => ({ x: left + share * width, y });
  const lane = page.getByRole('slider', SLIDER);
  const list = [
    ['drag on the plot', 'live', () => drag(page, at(0.1, plotY), at(0.6, plotY))],
    ['shift-drag on the plot', 'live', () => drag(page, at(0.5, plotY), at(0.6, plotY), { key: 'Shift' })],
    [
      'ctrl-scroll on the plot',
      'live',
      async () => {
        await page.mouse.move(left + 0.8 * width, plotY);
        await page.keyboard.down('Control');
        await page.mouse.wheel(0, -200);
        await page.keyboard.up('Control');
      }
    ],
    ['double-click on the plot', 'live', () => page.mouse.dblclick(left + 0.5 * width, plotY)],
    ['alt-drag on the plot', 'saved', () => drag(page, at(0.5, plotY), at(0.6, plotY), { key: 'Alt' })],
    ['drag on the lane', 'saved', () => drag(page, at(0.5, laneY), at(0.6, laneY))],
    ['drag from the lane down into the plot', 'saved', () => drag(page, at(0.5, laneY), at(0.6, plotY))],
    ['double-click on the lane', 'saved', () => page.mouse.dblclick(left + 0.5 * width, laneY)],
    ['arrow key on the lane', 'saved', () => lane.press('ArrowRight')],
    ['click on the lane', 'neither', () => page.mouse.click(left + 0.5 * width, laneY)],
    ['right-button drag on the lane', 'neither', () => drag(page, at(0.5, laneY), at(0.6, laneY), { button: 'right' })],
    [
      'drag on the lane, then Escape',
      'neither',
      async () => {
        await page.mouse.move(left + 0.5 * width, laneY);
        await page.mouse.down();
        await page.mouse.move(left + 0.6 * width, laneY, { steps: 10 });
        await page.keyboard.press('Escape');
        await page.mouse.move(left + 0.7 * width, laneY, { steps: 5 });
        await page.mouse.up();
      }
    ]
  ];
  const results = {};
  for (const [name, expected, act] of list) {
    // Zoomed in a step and shifted a second, so a reset shows too
    await press(page, 'Reset Zoom');
    await press(page, 'Reset Shift');
    await press(page, 'Zoom In');
    await lane.press('Shift+ArrowRight');
    await pause(150);
    const before = { shift: await shiftMs(page), live: await onScreen(page, 'live') };
    await act();
    await pause(400);
    const after = { shift: await shiftMs(page), live: await onScreen(page, 'live') };
    const moved = [
      ...(after.shift !== before.shift ? ['saved'] : []),
      ...(after.live === null || Math.abs(after.live - before.live) > 1 ? ['live'] : [])
    ];
    results[name] = { moved: moved.join(' and ') || 'neither', expected };
  }
  await context.close();
  return results;
}

async function smoothness(browser, seconds) {
  const { context, page } = await openRuns(browser, `smoothness: ${seconds} s`, { runs: 'launch', view: seconds });
  await page.evaluate(() => (window.__benchChanges = []));
  const { left, width, laneY } = await places(page);
  const cdp = await context.newCDPSession(page);
  const results = {};
  for (const [mode, rate] of [
    ['hover', 1],
    ['drag', 1],
    ['hover', SLOWDOWN],
    ['drag', SLOWDOWN]
  ]) {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate });
    await page.mouse.move(left + width / 2, laneY);
    if (mode === 'drag') await page.mouse.down();
    await browser.startTracing(page, { categories: TRACE_CATEGORIES });
    await page.evaluate(startMeasure);
    const startedAt = performance.now();
    let moves = 0;
    const inFlight = new Set();
    for (let t = 0; t < SWEEP_MS; t = performance.now() - startedAt) {
      // 300 px either way, there and back every 3 s
      const move = page.mouse.move(left + width / 2 + 300 * Math.sin((2 * Math.PI * t) / 3_000), laneY);
      inFlight.add(move);
      move.finally(() => inFlight.delete(move));
      moves++;
      if (inFlight.size >= MOVES_IN_FLIGHT) await Promise.race(inFlight);
      await pause(8);
    }
    await Promise.all(inFlight);
    const result = await page.evaluate(stopMeasure, MEASURE_ARGS);
    result.frames = framesFromTrace(await browser.stopTracing(), SWEEP_MS / 1000);
    result.pointerMoves = moves;
    if (mode === 'drag') await page.mouse.up();
    results[rate === 1 ? mode : `${mode}, CPU ${rate}x slower`] = result;
  }
  await context.close();
  return results;
}

const browser = await launchBrowser({ headed });
const output = { url: benchUrl.origin, aimSdPx: AIM_SD_PX, accuracy: {}, gestures: {}, smoothness: {} };
try {
  for (const pair of wants('accuracy') ? ['launch', 'messy'] : []) {
    output.accuracy[pair] = {};
    for (const view of VIEWS) output.accuracy[pair][view.name] = await accuracy(browser, pair, view);
  }
  if (wants('gestures')) output.gestures = await gestures(browser);
  for (const seconds of wants('smoothness') ? [60, 1200] : [])
    output.smoothness[`${seconds} s in view`] = await smoothness(browser, seconds);
} finally {
  await browser.close();
}
console.log(JSON.stringify(output, null, 2));
