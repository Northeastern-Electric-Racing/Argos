// The graph-alignment benchmark (#1133-#1136): each spike lines the same ten pairs of Runs up through its own controls,
// with real mouse and keyboard input, and is judged on how close it gets and what that takes.
//
//   node bench/align-bench.mjs <url> [--headed] [--trials=<n>]
//
// Each trial opens /overlay-bench?late=<ms>, zoomed to about a minute, waits for the live launch to be on screen, and calls the branch's
// bench/align-driver.mjs: `export async function align({ page, person, trial })`. A driver knows only what a person
// sees: person.look() and its own controls on the page, never the trial's lateness. It may export `before(page)`, run
// while the page is ready but before the live launch, for a control used ahead of time (its inputs count too).
// Prints one JSON object; progress goes to stderr. BENCH_GPU and BENCH_SW as in overlay-bench.mjs.
import { framesFromTrace, isolate, launchBrowser, TRACE_CATEGORIES } from './browser.mjs';
import { align, before } from './align-driver.mjs';

const SAVED_LAUNCH_MS = 3_000;
/** How long after the live launch a trial starts: enough of it on screen to recognise. */
const SEEN_MS = 2_500;
/** How much later (earlier for negative) the live Run launches than the saved one; blip: a throttle blip before it. */
const TRIALS = [
  { lateMs: 5_370, blip: 0 },
  { lateMs: -1_840, blip: 0 },
  { lateMs: 2_210, blip: 1 },
  { lateMs: 8_930, blip: 0 },
  { lateMs: 640, blip: 0 },
  { lateMs: 12_450, blip: 1 },
  { lateMs: -920, blip: 0 },
  { lateMs: 3_760, blip: 0 },
  { lateMs: 7_080, blip: 1 },
  { lateMs: 1_530, blip: 0 }
];
/** Keystroke-level model (Card, Moran & Newell): seconds a practised person takes for each kind of action. */
const SECONDS = { point: 1.1, button: 0.1, key: 0.28, think: 1.35 };
/** How far off (px, either way) a person reads or points at a spot on the graph. */
const LOOK_PX = 1.5;
const AIM_PX = 2;

/** The same noise for every branch: a small seeded generator (mulberry32). */
function random(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** A person at the page: imprecise eyes and hands, and a count of what they did. Every driver acts through this. */
function personAt(page, seed) {
  const next = random(seed);
  const off = (px) => (next() * 2 - 1) * px;
  const did = { point: 0, button: 0, key: 0, think: 0 };
  return {
    did,
    /** Where the two launches look to be: { saved: {x, y}, live: {x, y} } in client px. */
    async look() {
      did.think++;
      const { savedLaunch, liveLaunch } = await page.evaluate(() => window.overlayBench.alignment());
      const blur = ({ x, y }) => ({ x: x + off(LOOK_PX), y: y + off(LOOK_PX) });
      return { saved: blur(savedLaunch), live: blur(liveLaunch) };
    },
    /** Moves the mouse to a spot on the graph, in `steps` moves, landing a little off. */
    async point({ x, y }, steps = 20) {
      did.point++;
      await page.mouse.move(x + off(AIM_PX), y + off(AIM_PX), { steps });
    },
    async press() {
      did.button++;
      await page.mouse.down();
    },
    async release() {
      did.button++;
      await page.mouse.up();
    },
    /** Points at a control (a Playwright locator; big enough to hit) and clicks it. */
    async click(locator) {
      did.point++;
      did.button += 2;
      await locator.click();
    },
    async key(name) {
      did.key++;
      await page.keyboard.press(name);
    },
    async type(text) {
      did.key += text.length;
      await page.keyboard.type(text);
    }
  };
}

const args = process.argv.slice(2);
const target = args.find((arg) => !arg.startsWith('--')) ?? 'http://localhost:4203';
const benchUrl = new URL('/overlay-bench', target);
const count = Number(args.find((arg) => arg.startsWith('--trials='))?.split('=')[1] ?? TRIALS.length);
const round = (value) => Math.round(value * 10) / 10;
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return round(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2);
};

const browser = await launchBrowser(args.includes('--headed'));
const trials = [];
try {
  for (const [index, { lateMs, blip }] of TRIALS.slice(0, count).entries()) {
    const context = await browser.newContext({
      viewport: args.includes('--headed') ? null : { width: 1440, height: 900 }
    });
    await isolate(context, benchUrl.origin);
    const page = await context.newPage();
    page.on('pageerror', (error) => console.error(`[${index}] page error: ${error.message}`));
    const url = new URL(benchUrl);
    url.search = new URLSearchParams({ late: String(lateMs), blip: String(blip) }).toString();
    await page.goto(url.href);
    await page.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 120_000 });
    const ready = Date.now();
    await page.evaluate(() => window.overlayBench.zoom(20));
    const person = personAt(page, index + 1);
    await before?.({ page, person, trial: index });
    await page.waitForTimeout(Math.max(0, SAVED_LAUNCH_MS + lateMs + SEEN_MS - (Date.now() - ready)));

    await page.evaluate(() => window.overlayBench.savedLayerStats(true));
    await browser.startTracing(page, { categories: TRACE_CATEGORIES });
    const startedAt = Date.now();
    await align?.({ page, person, trial: index });
    await page.waitForTimeout(500);
    const measuredMs = Date.now() - startedAt;
    const frames = framesFromTrace(await browser.stopTracing(), measuredMs);
    const { errorMs, offsetMs } = await page.evaluate(() => window.overlayBench.alignment());
    const { drawMs } = await page.evaluate(() => window.overlayBench.savedLayerStats());
    const { did } = person;
    const seconds = Object.entries(did).reduce((sum, [action, times]) => sum + times * SECONDS[action], 0);
    const trial = {
      lateMs,
      blip,
      offsetMs: round(offsetMs),
      errorMs: round(errorMs),
      personSeconds: round(seconds),
      did,
      redraws: drawMs.length,
      slowestRedrawMs: round(Math.max(0, ...drawMs)),
      frames
    };
    trials.push(trial);
    console.error(`[${index}] late ${lateMs} ms${blip ? ' (blip)' : ''}: ${trial.errorMs} ms off, ${trial.personSeconds} s`);
    await context.close();
  }
} finally {
  await browser.close();
}
const errors = trials.map(({ errorMs }) => Math.abs(errorMs));
const total = (state) => trials.reduce((sum, { frames }) => sum + frames[state], 0);
const wanted = total('fresh') + total('stale') + total('dropped');
console.log(
  JSON.stringify(
    {
      url: benchUrl.origin,
      summary: {
        medianErrorMs: median(errors),
        worstErrorMs: Math.max(...errors),
        medianPersonSeconds: median(trials.map(({ personSeconds }) => personSeconds)),
        medianRedraws: median(trials.map(({ redraws }) => redraws)),
        slowestRedrawMs: Math.max(...trials.map(({ slowestRedrawMs }) => slowestRedrawMs)),
        droppedPct: wanted ? round((total('dropped') / wanted) * 100) : null
      },
      trials
    },
    null,
    2
  )
);
