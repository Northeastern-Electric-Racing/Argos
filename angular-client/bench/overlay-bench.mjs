// The graph-overlay benchmark (#842's spikes): opens /overlay-bench in Chromium for each scenario, measures frame
// pacing, frames drawn, long tasks and heap in the page, and prints one JSON object.
//
//   node bench/overlay-bench.mjs <url> [--extra] [--headed] [--input] [--runs=5] [--topics=2] [--data=laps] [--only=B,D]
//
// <url> is the client's origin (http://localhost:4203) or its /overlay-bench URL. Scenarios: A without the saved
// layer; B with it; C with it, zoomed 2x then panned -60 s / +60 s alternately every 2 s. --extra adds D, zoomed 2x
// then panned 1 s every frame, turning every 2 s, as a continuous shift-drag would, and controls C0 and D0: C and D
// without the saved layer, for the live chart's own cost of a zoom or pan. Each runs 5 s of warm-up, then 30 s
// measured. --runs, --topics and --data (#1141) set how many saved graphs the scenarios with a saved layer draw, of how
// many topics, and of what (see overlay-bench.component.ts); #1099 has only --runs=1. --input adds scenarios driven with
// the real mouse and keyboard: G, shift-drags to and fro and ctrl-wheel zooms, on any overlay branch; and L, over the
// saved graphs' legend, hiding and showing one a second. --only runs just the scenarios named. Requests to other origins (a local scylla-server) are blocked. Progress goes to stderr.
// Headless by default, at 1x on software rendering; BENCH_GPU=1 runs it on the GPU (ANGLE on Metal, macOS). --headed
// opens Google Chrome in a visible window at the display's own pixel ratio and refresh rate, on the GPU unless BENCH_SW=1.
// Frames come from a Chrome trace, one per vsync: fresh (the live chart moved on screen), stale (the screen updated
// without the main thread's update), dropped (nothing presented for a vsync that had something to show).
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';

const WARM_UP_MS = 5_000;
const MEASURE_MS = 30_000;
/** A frame over this missed the 60 Hz deadline at least once. */
const SLOW_FRAME_MS = 20;
/** How long after a zoom or pan its frames count towards afterChange. */
const AFTER_CHANGE_MS = 250;

/** Playwright isn't a dependency of the client; use a global install when the client doesn't have it. */
async function loadPlaywright() {
  try {
    return await import('playwright');
  } catch {
    const root = execSync('npm root -g', { encoding: 'utf8' }).trim();
    return createRequire(`${root}/`)('playwright');
  }
}

const args = process.argv.slice(2);
const option = (name) => args.find((arg) => arg.startsWith(`--${name}=`))?.split('=')[1];
const runs = Number(option('runs') ?? 1);
const only = option('only')?.split(',');
const target = args.find((arg) => !arg.startsWith('--')) ?? 'http://localhost:4203';
const benchUrl = new URL(target.includes('/overlay-bench') ? target : '/overlay-bench', target);
const scenarios = [
  { name: 'A', saved: 0 },
  { name: 'B', saved: 1 },
  { name: 'C', saved: 1, driver: 'zoom-pan' },
  ...(args.includes('--extra')
    ? [
        { name: 'C0', saved: 0, driver: 'zoom-pan' },
        { name: 'D', saved: 1, driver: 'drag' },
        { name: 'D0', saved: 0, driver: 'drag' }
      ]
    : []),
  ...(args.includes('--input')
    ? [
        { name: 'G', saved: 1, input: gestures },
        { name: 'L', saved: 1, input: legend }
      ]
    : [])
].filter(({ name }) => !only || only.includes(name));

/** G's input until `done`: from a 2x zoom, shift-drags right and left, then a ctrl-wheel zoom in and back out. */
async function gestures(page, done) {
  const box = await page.locator('graph canvas:not([data-layer])').boundingBox();
  const at = (fx) => [box.x + box.width * fx, box.y + box.height / 2];
  const draws = () => page.evaluate(() => window.overlayBench.savedLayerStats().drawMs.length);
  await page.keyboard.down('Shift');
  await page.mouse.move(...at(0.3));
  while (!done()) {
    for (const to of [0.6, 0.3]) {
      await page.mouse.down();
      await page.mouse.move(...at(to), { steps: 40 });
      await page.mouse.up();
    }
    await page.keyboard.up('Shift');
    await page.keyboard.down('Control');
    for (const by of [-100, -100, 100, 100]) {
      await page.mouse.wheel(0, by);
      await page.waitForTimeout(100);
    }
    await page.keyboard.up('Control');
    await page.keyboard.down('Shift');
  }
  await page.keyboard.up('Shift');
  // The saved layer only redraws when the view moves
  if (!(await draws())) throw new Error('G: the gestures moved nothing');
}

/** L's input until `done`: the mouse over each legend entry in turn, clicking every other one to hide or show it. */
async function legend(page, done) {
  const entries = page.locator('saved-legend button');
  const count = await entries.count();
  if (!count) throw new Error('L: no saved legend on this page');
  for (let i = 0; !done(); i++) {
    const box = await entries.nth(i % count).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 10 });
    await page.waitForTimeout(400);
    if (i % 2) await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  }
}

/** In the page: zooms and pans as the scenario says, noting when each change happened. */
function startDriver(driver) {
  const changes = [];
  window.__benchChanges = changes;
  if (!driver) return;
  const bench = window.overlayBench;
  bench.zoom(2);
  changes.push(performance.now());
  if (driver === 'zoom-pan') {
    // Earlier first, so the live lines, which grow from the saved graph's start, stay in view
    let sign = -1;
    const timer = setInterval(() => {
      bench.pan(sign * 60_000);
      changes.push(performance.now());
      sign = -sign;
    }, 2_000);
    window.__benchStopDriver = () => clearInterval(timer);
  } else {
    const startedAt = performance.now();
    let frame = 0;
    const step = () => {
      const sign = Math.floor((performance.now() - startedAt) / 2_000) % 2 === 0 ? -1 : 1;
      bench.pan(sign * 1_000);
      changes.push(performance.now());
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    window.__benchStopDriver = () => cancelAnimationFrame(frame);
  }
}

/** In the page: starts recording frames and long tasks, and clears what came before. */
function startMeasure() {
  const measure = { frames: [], longTasks: [], inputs: [], stopped: false };
  window.__benchMeasure = measure;
  window.__benchChanges.length = 0;
  window.overlayBench.savedLayerStats?.(true);
  measure.observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) measure.longTasks.push(entry.duration);
  });
  measure.observer.observe({ type: 'longtask' });
  // From each click, or the mouse reaching a legend entry, to the next paint, which shows its effect
  measure.inputObserver = new PerformanceObserver((list) => {
    for (const { name, duration } of list.getEntries()) {
      if (name === 'click' || name === 'pointerenter') measure.inputs.push(duration);
    }
  });
  measure.inputObserver.observe({ type: 'event', durationThreshold: 16 });
  const frame = (time) => {
    if (measure.stopped) return;
    measure.frames.push(time);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

/** In the page: stops recording and sums it up. */
function stopMeasure({ slowFrameMs, afterChangeMs }) {
  const measure = window.__benchMeasure;
  measure.stopped = true;
  measure.observer.disconnect();
  measure.inputObserver.disconnect();
  window.__benchStopDriver?.();

  const round = (value) => Math.round(value * 100) / 100;
  const percentile = (values, p) => {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    return round(sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]);
  };
  const summary = (values) => ({
    count: values.length,
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    max: values.length ? round(Math.max(...values)) : null
  });

  const { frames } = measure;
  const intervals = frames.slice(1).map((time, i) => time - frames[i]);
  const result = {
    raf: { ...summary(intervals), over20ms: intervals.filter((ms) => ms > slowFrameMs).length },
    longTasks: { count: measure.longTasks.length, totalMs: round(measure.longTasks.reduce((sum, ms) => sum + ms, 0)) },
    usedJSHeapSize: performance.memory?.usedJSHeapSize ?? null
  };

  if (measure.inputs.length) result.inputToPaintMs = summary(measure.inputs);

  // The slowest frame in the moments after each zoom or pan: does the live chart hitch while the saved layer redraws?
  const changes = window.__benchChanges;
  if (changes.length) {
    const worst = changes
      .map((at) => Math.max(0, ...intervals.filter((_, i) => frames[i + 1] > at && frames[i + 1] <= at + afterChangeMs)))
      .filter((ms) => ms > 0);
    result.afterChange = { changes: changes.length, worstFrameMs: summary(worst) };
  }
  const saved = window.overlayBench.savedLayerStats?.();
  if (saved) {
    // drawMs: the worker's time per draw up to its frame's commit, which would otherwise be main-thread time; scriptMs:
    // the drawing calls alone (Chrome rasterizes them at the commit). lagMs: from a view change being posted to the
    // worker committing the frame of the draw that covers it.
    result.savedLayer = {
      draws: saved.drawMs.length,
      drawMs: summary(saved.drawMs),
      scriptMs: summary(saved.scriptMs),
      lagMs: summary(saved.lagsMs),
      // #1099's second chart: how far out of line with the live chart each redraw left it, and was at the end (px)
      ...(saved.misalignPx ? { misalignPx: summary(saved.misalignPx), misalignNowPx: saved.misalignNowPx } : {})
    };
  }
  return result;
}

/** In the page: the WebGL renderer, so the numbers can be read as GPU or software rendering. */
function webglRenderer() {
  const gl = document.createElement('canvas').getContext('webgl');
  if (!gl) return 'no WebGL';
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
}

const { chromium } = await loadPlaywright();
const headed = args.includes('--headed');
// Headed: BENCH_SW=1 turns the GPU off (software compositing, SwiftShader for WebGL), and occluded-window throttling
// is off so a covered window keeps drawing.
const browser = await chromium.launch(
  headed
    ? {
        channel: 'chrome',
        headless: false,
        args: [
          '--use-mock-keychain',
          '--enable-precise-memory-info',
          '--window-size=1440,1000',
          '--window-position=0,0',
          '--disable-backgrounding-occluded-windows',
          '--disable-renderer-backgrounding',
          '--disable-background-timer-throttling',
          ...(process.env.BENCH_SW ? ['--disable-gpu', '--enable-unsafe-swiftshader'] : [])
        ]
      }
    : {
        headless: true,
        args: [
          '--use-mock-keychain',
          '--enable-precise-memory-info',
          ...(process.env.BENCH_GPU ? ['--enable-gpu', '--use-angle=metal', '--ignore-gpu-blocklist'] : [])
        ]
      }
);

/**
 * Frames the page's compositor reported in the trace (the PipelineReporter events behind DevTools' frames track), one
 * per vsync. A vsync can carry two reporters when the main thread's update is pipelined into the next frame (one
 * PRESENTED_PARTIAL, one PRESENTED_ALL); it counts once, as fresh if any reporter presented the main thread's update.
 * fresh: the screen showed new main-thread content (the live chart moved); stale: the screen updated without it;
 * dropped: nothing was presented for a vsync that had something to show; idle: nothing new to show.
 */
function framesFromTrace(buffer, seconds) {
  const parsed = JSON.parse(buffer.toString());
  const events = parsed.traceEvents ?? parsed;
  const reporters = events.filter((e) => e.name === 'PipelineReporter' && e.ph === 'b');
  const byPid = {};
  for (const e of reporters) byPid[e.pid] = (byPid[e.pid] ?? 0) + 1;
  // The page's renderer reports the most frames (the browser UI barely changes)
  const pid = Number(Object.entries(byPid).sort((a, b) => b[1] - a[1])[0]?.[0]);
  const vsyncs = new Map();
  for (const e of reporters) {
    if (e.pid !== pid) continue;
    const report = e.args?.frame_reporter ?? e.args?.chrome_frame_reporter ?? {};
    const key = `${report.frame_source}:${report.frame_sequence}`;
    if (!vsyncs.has(key)) vsyncs.set(key, new Set());
    vsyncs.get(key).add(report.state);
  }
  const counts = { fresh: 0, stale: 0, dropped: 0, idle: 0 };
  for (const states of vsyncs.values()) {
    if (states.has('STATE_PRESENTED_ALL')) counts.fresh++;
    else if (states.has('STATE_PRESENTED_PARTIAL')) counts.stale++;
    else if (states.has('STATE_DROPPED')) counts.dropped++;
    else counts.idle++;
  }
  const wanted = counts.fresh + counts.stale + counts.dropped;
  const pct = (n) => (wanted ? Math.round((n / wanted) * 1000) / 10 : null);
  return {
    ...counts,
    vsyncs: vsyncs.size,
    freshPerSecond: Math.round((counts.fresh / seconds) * 10) / 10,
    stalePct: pct(counts.stale),
    droppedPct: pct(counts.dropped)
  };
}
const output = { url: benchUrl.origin, runs, topics: option('topics'), data: option('data'), renderer: null, scenarios: {} };
try {
  for (const scenario of scenarios) {
    const context = await browser.newContext({ viewport: headed ? null : { width: 1440, height: 900 } });
    // Synthetic data only: cut the app shell off from any backend running on this machine, whose live topics would
    // load the main thread unevenly across scenarios. The dev server (same origin) still serves the client.
    await context.route(
      (url) => url.origin !== benchUrl.origin,
      (route) => route.abort()
    );
    await context.routeWebSocket(/\/socket\.io\//, (ws) => ws.close());
    const page = await context.newPage();
    page.on('pageerror', (error) => console.error(`[${scenario.name}] page error: ${error.message}`));
    const url = new URL(benchUrl);
    url.searchParams.set('saved', String(scenario.saved && runs));
    for (const name of ['topics', 'data']) if (option(name)) url.searchParams.set(name, option(name));
    console.error(`[${scenario.name}] ${url}`);
    await page.goto(url.href);
    await page.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 120_000 });
    output.renderer ??= await page.evaluate(webglRenderer);
    await page.evaluate(startDriver, scenario.driver ?? null);
    if (scenario.input) await page.evaluate(() => window.overlayBench.zoom(2));
    await page.waitForTimeout(WARM_UP_MS);
    await browser.startTracing(page, {
      categories: ['disabled-by-default-devtools.timeline.frame', 'benchmark', 'devtools.timeline']
    });
    await page.evaluate(startMeasure);
    const startedAt = Date.now();
    const until = startedAt + MEASURE_MS;
    if (scenario.input) await scenario.input(page, () => Date.now() >= until);
    await page.waitForTimeout(Math.max(0, until - Date.now()));
    // Real input may run on a little to finish a gesture
    const seconds = (Date.now() - startedAt) / 1000;
    const result = await page.evaluate(stopMeasure, { slowFrameMs: SLOW_FRAME_MS, afterChangeMs: AFTER_CHANGE_MS });
    result.frames = framesFromTrace(await browser.stopTracing(), seconds);
    result.screen = await page.evaluate(() => ({ dpr: devicePixelRatio, width: innerWidth, height: innerHeight }));
    // usedJSHeapSize at the end counts garbage the live chart makes every frame; after a GC it is what stays
    await (await context.newCDPSession(page)).send('HeapProfiler.collectGarbage');
    result.usedJSHeapSizeAfterGC = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? null);
    output.scenarios[scenario.name] = result;
    await context.close();
  }
} finally {
  await browser.close();
}
console.log(JSON.stringify(output, null, 2));
