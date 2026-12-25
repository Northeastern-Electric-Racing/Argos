// #1143's benchmark: can the gap shown on hover be trusted, and is hovering as smooth as before? Drives the real mouse
// over /overlay-bench in headless Chromium and prints one JSON object. Needs a development build (it reads the hover
// table through Angular's debug API). Progress goes to stderr.
//
//   node bench/saved-gap-hover.mjs <url> [--baseline <url>] [--rounds <n>] [--cpu <n>] [--headed]
//
// <url> is the client's origin, or its /overlay-bench URL when it's served under a path. --baseline is the same page of
// the build to compare smoothness with (#1099 as it was): each round measures both, taking turns to go first, so other
// work on the machine falls on both alike. --cpu slows the page's main thread that many times, as a slower laptop would.
// Software rendering, or the GPU with BENCH_GPU=1 (ANGLE on Metal, macOS), as overlay-bench.mjs.
//
// accuracy (?uneven=1: topics at 10 to 1000 ms, with gaps, against curves whose true value is known at any time):
//   - reading: how far each saved value shown is from this script's own straight line between the saved samples
//   - curve: how far it is from the true curve there, and how far the nearest saved sample would have been
//   - sign: how often the gap's sign is right, for gaps shown plainly and for those marked as unsure (≈)
//   - inGaps: values shown inside a dropout; samplesChanged: saved samples that differ after all the hovering
// smoothness (?saved=1: ten topics at 100 Hz over 1.2M saved points, zoomed to the first minute): the pointer still
//   off the graph ("away"), and sweeping over it ("hover"). Frames as in overlay-bench.mjs; busyPct is the main
//   thread's share of the time spent working, which other load on the machine moves less than frame counts.
import { FRAME_CATEGORIES, framesFromTrace, loadPlaywright } from './bench.utils.mjs';

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const pageUrl = (target) => new URL(target.includes('/overlay-bench') ? target : '/overlay-bench', target);
const spike = pageUrl(args[0] ?? 'http://localhost:4203');
const baseline = option('--baseline') && pageUrl(option('--baseline'));
const rounds = Number(option('--rounds') ?? 2);
const cpu = Number(option('--cpu') ?? 1);

const LIVE_MS = 40_000;
const WARM_UP_MS = 6_000;
const MEASURE_MS = 15_000;
const SLOW_FRAME_MS = 20;

const round = (value, digits = 3) => Number(value.toFixed(digits));
const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? round(sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]) : null;
};

async function openBench(browser, url, query) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.route(
    ({ origin }) => origin !== url.origin,
    (route) => route.abort()
  );
  await context.routeWebSocket(/\/socket\.io\//, (ws) => ws.close());
  const page = await context.newPage();
  page.on('pageerror', (error) => console.error(`page error: ${error.message}`));
  await page.goto(`${url.href}?${query}`);
  await page.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 120_000 });
  const box = await page.locator('graph canvas:not([data-layer])').boundingBox();
  return { context, page, box };
}

/** In the page: what the hover table shows, unrounded times included, with the true curve at each reading. */
function readTable() {
  const readout = document.querySelector('gap-readout');
  if (!readout) return [];
  return window.ng
    .getComponent(readout)
    .reading()
    .rows.map(({ key, time, live, saved, gap, unsure, decimals }) => {
      const curve = window.overlayBench.savedGraph.some((series) => series.key === key)
        ? window.overlayBench.savedCurve(key, time)
        : null;
      return { key, time, live, saved, gap, unsure, decimals, curve };
    });
}

const savedSamples = (page) =>
  page.evaluate(() =>
    window.overlayBench.savedGraph.map(({ key, times, values }) => ({ key, times: [...times], values: [...values] }))
  );

/** The saved line at `time` by a plain walk through its samples, and its sample nearest in time. */
function expectedAt({ times, values }, time) {
  const after = times.findIndex((t) => t >= time);
  if (after < 0) return {};
  if (times[after] === time) return { line: values[after], nearest: values[after], interval: 0 };
  if (after === 0) return {};
  const interval = times[after] - times[after - 1];
  const share = (time - times[after - 1]) / interval;
  return {
    line: values[after - 1] * (1 - share) + values[after] * share,
    nearest: share <= 0.5 ? values[after - 1] : values[after],
    interval
  };
}

async function accuracy(browser) {
  const { context, page, box } = await openBench(browser, spike, 'uneven=1');
  const before = await savedSamples(page);
  console.error(`accuracy: ${LIVE_MS / 1000} s of live data first`);
  await page.waitForTimeout(LIVE_MS);
  const rows = [];
  // Over the live lines, at the whole 2 minutes and zoomed in to 30 s from the start
  for (const [zoom, share] of [
    [1, 0.3],
    [4, 0.95]
  ]) {
    if (zoom > 1) await page.evaluate((factor) => window.overlayBench.zoom(factor), zoom);
    for (let i = 0; i < 200; i++) {
      await page.mouse.move(box.x + 60 + ((box.width - 120) * share * i) / 200, box.y + 80 + ((i * 37) % 400));
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      rows.push(...(await page.evaluate(readTable)));
    }
  }
  const after = await savedSamples(page);
  await context.close();

  const samplesChanged = before.reduce(
    (count, { times, values }, i) =>
      count + times.filter((t, k) => t !== after[i].times[k] || values[k] !== after[i].values[k]).length,
    0
  );
  const series = new Map(before.map((entry) => [entry.key, entry]));
  const readings = rows
    .filter(({ saved }) => saved !== null)
    .map((row) => ({ ...row, ...expectedAt(series.get(row.key), row.time) }));
  const topics = {};
  for (const key of new Set(readings.map((reading) => reading.key))) {
    const of = readings.filter((reading) => reading.key === key);
    const error = (from) => of.map((reading) => Math.abs(reading[from] - reading.curve));
    topics[key] = {
      readings: of.length,
      sampleMs: series.get(key).times[1] - series.get(key).times[0],
      curveError: { p50: percentile(error('saved'), 50), max: percentile(error('saved'), 100) },
      nearestSampleError: { p50: percentile(error('nearest'), 50), max: percentile(error('nearest'), 100) }
    };
  }
  const gaps = readings.filter(({ gap }) => gap !== null);
  const signs = (unsure) => {
    const of = gaps.filter((reading) => reading.unsure === unsure);
    const right = of.filter(
      ({ live, curve, gap }) => Math.sign(gap) === Math.sign(live - curve) || Math.abs(live - curve) < 0.01
    );
    const wrong = of.filter((reading) => !right.includes(reading)).map(({ key }) => key);
    return {
      gaps: of.length,
      rightPct: of.length ? round((right.length / of.length) * 100, 1) : null,
      wrongByTopic: Object.fromEntries([...new Set(wrong)].map((key) => [key, wrong.filter((k) => k === key).length]))
    };
  };
  return {
    readings: readings.length,
    // Beyond the half of its last decimal that rounding takes
    readingMaxError: round(
      Math.max(0, ...readings.map(({ saved, line, decimals }) => Math.abs(saved - line) - 0.5 / 10 ** decimals))
    ),
    addUp: gaps.every(({ live, saved, gap, decimals }) => gap === Number((live - saved).toFixed(decimals))),
    inGaps: readings.filter(({ interval }) => interval >= 3_000).length,
    samplesChanged,
    sign: { plain: signs(false), unsure: signs(true) },
    topics
  };
}

/** Sweeps the pointer over the graph, with real mouse events about every 8 ms, until `until`. */
async function sweep(page, box, until) {
  let moves = 0;
  for (let i = 0; Date.now() < until; i++) {
    const next = Date.now() + 8;
    const x = 0.27 + 0.22 * Math.sin(i / 60);
    const y = 0.42 + 0.3 * Math.sin(i / 97);
    await page.mouse.move(box.x + box.width * x, box.y + box.height * y);
    moves++;
    const spare = next - Date.now();
    if (spare > 0) await new Promise((done) => setTimeout(done, spare));
  }
  return moves;
}

async function smoothness(browser, url, hover) {
  const { context, page, box } = await openBench(browser, url, 'saved=1');
  await page.evaluate(() => window.overlayBench.zoom(20));
  if (hover) await sweep(page, box, Date.now() + WARM_UP_MS);
  else await page.waitForTimeout(WARM_UP_MS);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
  const busy = async () => {
    const { metrics } = await cdp.send('Performance.getMetrics');
    const of = (name) => metrics.find((metric) => metric.name === name).value;
    return { at: of('Timestamp'), task: of('TaskDuration'), layout: of('LayoutDuration') + of('RecalcStyleDuration') };
  };
  await browser.startTracing(page, { categories: FRAME_CATEGORIES });
  await page.evaluate(() => {
    const measure = { frames: [], longTasks: 0 };
    window.__hoverMeasure = measure;
    new PerformanceObserver((list) => (measure.longTasks += list.getEntries().length)).observe({ type: 'longtask' });
    const frame = (time) => {
      measure.frames.push(time);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  const start = await busy();
  let moves = 0;
  if (hover) moves = await sweep(page, box, Date.now() + MEASURE_MS);
  else await page.waitForTimeout(MEASURE_MS);
  const end = await busy();
  const { frames, longTasks } = await page.evaluate(() => window.__hoverMeasure);
  const traced = framesFromTrace(await browser.stopTracing(), MEASURE_MS / 1000);
  await context.close();
  const intervals = frames.slice(1).map((time, i) => time - frames[i]);
  const seconds = end.at - start.at;
  return {
    moves,
    droppedPct: traced.droppedPct,
    stalePct: traced.stalePct,
    freshPerSecond: traced.freshPerSecond,
    frameMs: { p50: percentile(intervals, 50), p95: percentile(intervals, 95), max: percentile(intervals, 100) },
    over20msPct: round((intervals.filter((ms) => ms > SLOW_FRAME_MS).length / intervals.length) * 100, 1),
    longTasks,
    busyPct: round(((end.task - start.task) / seconds) * 100, 1),
    layoutPct: round(((end.layout - start.layout) / seconds) * 100, 2)
  };
}

const { chromium } = await loadPlaywright();
const flags = [
  '--use-mock-keychain',
  ...(process.env.BENCH_GPU ? ['--enable-gpu', '--use-angle=metal', '--ignore-gpu-blocklist'] : [])
];
const browser = await chromium.launch(
  args.includes('--headed') ? { channel: 'chrome', headless: false, args: flags } : { args: flags }
);
const output = { headless: !args.includes('--headed'), gpu: !!process.env.BENCH_GPU, cpuSlowedBy: cpu };
try {
  output.accuracy = await accuracy(browser);
  output.smoothness = { away: {}, hover: {} };
  const builds = [['spike', spike], ...(baseline ? [['baseline', baseline]] : [])];
  for (let i = 0; i < rounds; i++) {
    for (const name of ['away', 'hover']) {
      for (const [build, url] of i % 2 ? builds.toReversed() : builds) {
        console.error(`smoothness: round ${i + 1}, ${name}, ${build}`);
        (output.smoothness[name][build] ??= []).push(await smoothness(browser, url, name === 'hover'));
      }
    }
  }
} finally {
  await browser.close();
}
console.log(JSON.stringify(output, null, 2));
