// The start-on-a-trigger benchmark (#1135): does arming the trigger line two Runs up, what does it take, and what does
// it cost? Drives the graph's own controls with real mouse and keyboard input and prints one JSON object.
//
//   node bench/trigger-bench.mjs <url> [--accuracy] [--cost] [--headed]
//
// <url> is the client's origin (http://localhost:4203). Both parts run unless one is named.
//   accuracy  Pairs of Runs that launch at other moments (/overlay-bench?runs=), several seeds a case. Each arms the
//             trigger before the live launch, waits for it to fire, and only then asks the page how far apart the two
//             launches are drawn (launchErrorMs, off the charts' scales). It never looks at the answer to act on it.
//   cost      The full load (ten topics at 100 Hz over a 20-minute saved graph): the same 30 s without the trigger, and
//             arming, firing and putting back over and over, then changing the level, which rescans 120k samples.
// Headless by default; --headed, BENCH_GPU and BENCH_SW are as in overlay-bench.mjs.
import { blockBackend, framesFromTrace, launchBrowser, TRACE_CATEGORIES, webglRenderer } from './bench.utils.mjs';

const MEASURE_MS = 30_000;
const WARM_UP_MS = 5_000;
/** How long after the shift changes its frames count towards the worst one. */
const AFTER_CHANGE_MS = 250;
/** Pages at once in the accuracy part: its samples are timed by the synthetic Run, not by when they are drawn. */
const AT_ONCE = 5;

const args = process.argv.slice(2);
const origin = new URL(args.find((arg) => !arg.startsWith('--')) ?? 'http://localhost:4203').origin;
const only = (part) => args.includes(`--${part}`) || !(args.includes('--accuracy') || args.includes('--cost'));

const PEDAL_MS = 10;
const SPEED_MS = 50;
/** `level` and `signal` are what is changed from the trigger's defaults (the first signal, past its middle). */
const CASES = [
  { name: 'clean, defaults (pedal past 50)', kind: 'clean', seeds: 10, sampleMs: PEDAL_MS },
  { name: 'messy, defaults (pedal past 50)', kind: 'messy', seeds: 15, sampleMs: PEDAL_MS },
  { name: 'messy, speed past its middle', kind: 'messy', seeds: 10, sampleMs: SPEED_MS, signal: 'CarState/Speed' },
  { name: 'messy, speed past 10', kind: 'messy', seeds: 10, sampleMs: SPEED_MS, signal: 'CarState/Speed', level: '10' },
  { name: 'false start, defaults', kind: 'false-start', seeds: 5, sampleMs: PEDAL_MS, nextAfterLaunch: true },
  { name: 'clean, armed 1 s after the launch', kind: 'clean', seeds: 3, sampleMs: PEDAL_MS, lateMs: 1_000 }
];

const round = (value) => (value === null ? null : Math.round(value * 10) / 10);
const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? round(sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]) : null;
};
const summary = (values) => ({ count: values.length, p50: percentile(values, 50), max: percentile(values, 100) });

/** The trigger's controls, by role and name, counting what a user would press. */
function hands(page) {
  const used = { clicks: 0, keys: 0 };
  const click = async (locator) => {
    await locator.click();
    used.clicks++;
  };
  const button = (name) => page.getByRole('button', { name, exact: true });
  return {
    used,
    open: () => click(button('Start on trigger')),
    arm: () => click(button('Arm trigger')),
    putBack: () => click(button('Put back')),
    next: () => click(button('Next live crossing')),
    async pickSignal(name) {
      await click(page.getByRole('combobox', { name: 'Trigger signal' }));
      await click(page.getByRole('option', { name }));
    },
    async setLevel(level) {
      const field = page.getByRole('spinbutton', { name: 'Trigger level' });
      await field.click({ clickCount: 3 });
      used.clicks++;
      await page.keyboard.type(level);
      used.keys += level.length;
    },
    linedUp: (timeout) =>
      button('Put back')
        .waitFor({ timeout })
        .then(() => true)
        .catch(() => false)
  };
}

const shiftMs = async (page) => Number(await page.locator('canvas[data-layer="saved"]').getAttribute('data-shift-ms'));
const launchErrorMs = (page) => page.evaluate(() => window.overlayBench.launchErrorMs());

async function open(browser, query, headed) {
  const context = await browser.newContext({ viewport: headed ? null : { width: 1440, height: 900 } });
  await blockBackend(context, origin);
  const page = await context.newPage();
  page.on('pageerror', (error) => console.error(`page error: ${error.message}`));
  await page.goto(`${origin}/overlay-bench?${query}`);
  await page.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 120_000 });
  return { context, page, openedAt: Date.now() };
}

async function runCase(browser, headed, { kind, signal, level, lateMs, nextAfterLaunch }, seed) {
  // 8 to 13 s in, whatever the saved Run does (4 to 10 s)
  const launchMs = 8_000 + ((seed * 1_370) % 5_000);
  const { context, page, openedAt } = await open(browser, `runs=${kind}&seed=${seed}&launch=${launchMs / 1_000}`, headed);
  const untilLaunch = (afterMs) => page.waitForTimeout(Math.max(0, openedAt + launchMs + afterMs - Date.now()));
  const user = hands(page);
  await user.open();
  if (signal) await user.pickSignal(signal);
  if (level) await user.setLevel(level);
  if (lateMs) await untilLaunch(lateMs);
  await user.arm();
  const armedBeforeLaunchMs = openedAt + launchMs - Date.now();
  const fired = await user.linedUp(20_000);
  const result = { seed, fired, armedBeforeLaunchMs, ...user.used };
  if (fired) {
    result.shiftMs = await shiftMs(page);
    result.errorMs = round(await launchErrorMs(page));
    // The trigger says so itself when the data has a gap at a crossing
    result.warned = (await page.getByRole('status').first().textContent()).includes(' gap ');
    if (nextAfterLaunch) {
      // The user sees the car really launch, apart from the saved launch
      await untilLaunch(1_000);
      await user.next();
      await page.waitForTimeout(200);
      result.afterNext = { errorMs: round(await launchErrorMs(page)), clicks: user.used.clicks };
    }
    await user.putBack();
    await page.waitForTimeout(200);
  }
  // Where the saved launch sits without the trigger
  result.unalignedMs = round(await launchErrorMs(page));
  await context.close();
  return result;
}

async function accuracy(browser, headed) {
  const cases = {};
  for (const { name, seeds, sampleMs, ...config } of CASES) {
    console.error(`[accuracy] ${name}: ${seeds} pairs of Runs`);
    const todo = Array.from({ length: seeds }, (_, i) => i + 1);
    const runs = [];
    const work = async () => {
      for (let seed = todo.shift(); seed !== undefined; seed = todo.shift())
        runs.push(await runCase(browser, headed, config, seed));
    };
    await Promise.all(Array.from({ length: headed ? 1 : AT_ONCE }, work));
    runs.sort((a, b) => a.seed - b.seed);
    const fired = runs.filter((run) => run.fired);
    const errors = fired.map(({ errorMs }) => Math.abs(errorMs));
    const within = (list) => `${list.filter((ms) => ms <= 2 * sampleMs).length} of ${runs.length}`;
    const missed = fired.filter(({ errorMs }) => Math.abs(errorMs) > 2 * sampleMs);
    const next = fired.flatMap(({ afterNext }) => (afterNext ? [Math.abs(afterNext.errorMs)] : []));
    cases[name] = {
      fired: `${fired.length} of ${runs.length}`,
      withinTwoSamples: within(errors),
      missedButWarned: `${missed.filter(({ warned }) => warned).length} of ${missed.length}`,
      unalignedMs: summary(runs.map(({ unalignedMs }) => Math.abs(unalignedMs))),
      errorMs: summary(errors),
      ...(next.length ? { afterNextLiveCrossing: { withinTwoSamples: within(next), errorMs: summary(next) } } : {}),
      clicks: runs[0].clicks,
      keys: runs[0].keys,
      runs
    };
  }
  return cases;
}

/** In the page: records frames, long tasks, and when the shift changes. */
function startMeasure() {
  const measure = { frames: [], longTasks: [], changes: [], stopped: false };
  window.__trigger = measure;
  window.overlayBench.savedLayerStats(true);
  new PerformanceObserver((list) => {
    for (const { duration } of list.getEntries()) measure.longTasks.push(duration);
  }).observe({ type: 'longtask' });
  const saved = document.querySelector('canvas[data-layer="saved"]');
  new MutationObserver(() => measure.changes.push(performance.now())).observe(saved, { attributeFilter: ['data-shift-ms'] });
  const frame = (time) => {
    if (measure.stopped) return;
    measure.frames.push(time);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

/** In the page: what was recorded. */
function stopMeasure() {
  const { frames, longTasks, changes } = window.__trigger;
  window.__trigger.stopped = true;
  const { drawMs, misalignPx } = window.overlayBench.savedLayerStats();
  return { frames, longTasks, changes, drawMs, misalignPx };
}

async function measured(browser, page, act) {
  await page.waitForTimeout(WARM_UP_MS);
  await browser.startTracing(page, { categories: TRACE_CATEGORIES });
  await page.evaluate(startMeasure);
  const until = Date.now() + MEASURE_MS;
  const acted = await act(() => until - Date.now());
  await page.waitForTimeout(Math.max(0, until - Date.now()));
  const { frames, longTasks, changes, drawMs, misalignPx } = await page.evaluate(stopMeasure);
  const trace = framesFromTrace(await browser.stopTracing(), MEASURE_MS);
  const intervals = frames.slice(1).map((time, i) => time - frames[i]);
  const worstAfter = changes.map((at) =>
    Math.max(0, ...intervals.filter((_, i) => frames[i + 1] > at && frames[i + 1] <= at + AFTER_CHANGE_MS))
  );
  return {
    ...acted,
    raf: { ...summary(intervals), over20ms: intervals.filter((ms) => ms > 20).length },
    longTasks: { count: longTasks.length, totalMs: round(longTasks.reduce((sum, ms) => sum + ms, 0)) },
    shiftChanges: changes.length,
    worstFrameAfterShiftMs: summary(worstAfter),
    savedRedraws: { ...summary(drawMs), misalignPxMax: percentile(misalignPx, 100) },
    frames: trace
  };
}

async function cost(browser, headed) {
  const scenarios = {
    'no trigger': async () => ({}),
    'arm, fire, put back': async (left, user) => {
      let fired = 0;
      // T0 rises past its middle every 5 s
      while (left() > 7_000) {
        await user.arm();
        if (await user.linedUp(7_000)) fired++;
        await new Promise((resolve) => setTimeout(resolve, 500));
        await user.putBack();
      }
      return { fired };
    },
    'change the level': async (left, user) => {
      let changes = 0;
      while (left() > 1_000) {
        await user.setLevel(String((changes % 9) - 4));
        changes++;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      return { levelChanges: changes };
    }
  };
  const results = {};
  for (const [name, act] of Object.entries(scenarios)) {
    console.error(`[cost] ${name}`);
    const { context, page } = await open(browser, 'saved=1', headed);
    const user = hands(page);
    if (name !== 'no trigger') await user.open();
    results[name] = await measured(browser, page, (left) => act(left, user));
    results.renderer ??= await page.evaluate(webglRenderer);
    await context.close();
  }
  return results;
}

const headed = args.includes('--headed');
const browser = await launchBrowser(headed);
const output = { url: origin };
try {
  if (only('cost')) output.cost = await cost(browser, headed);
  if (only('accuracy')) output.accuracy = await accuracy(browser, headed);
} finally {
  await browser.close();
}
console.log(JSON.stringify(output, null, 2));
