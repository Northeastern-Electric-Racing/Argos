// The graph-overlay benchmark (#842's spikes): opens /overlay-bench in Chromium for each scenario, measures frame
// pacing, frames drawn, long tasks and heap in the page, and prints one JSON object.
//
//   node bench/overlay-bench.mjs <url> [--extra] [--scroll] [--only=B,S] [--headed]
//
// <url> is the client's origin (http://localhost:4203) or its /overlay-bench URL. Scenarios: A without the saved
// layer; B with it; C with it, zoomed 2x then panned -60 s / +60 s alternately every 2 s. --extra adds D, zoomed 2x
// then panned 1 s every frame, turning every 2 s, as a continuous shift-drag would, and controls C0 and D0: C and D
// without the saved layer, for the live chart's own cost of a zoom or pan. --scroll adds #1142's scenarios, on a 30 s
// window that scrolls with the newest data: S with the saved graph; W with lines that swell and shrink, so the y range
// keeps changing too; G with a real mouse on the graph (shift-drag to pan, ctrl-scroll to zoom, double-click back to
// live, over and over); and controls S0, W0 and G0 without the saved layer. --only=<names> runs just those. Each runs
// 5 s of warm-up (the scrolling ones 35 s, to fill the window with live lines), then 30 s measured. Requests to other origins (a local scylla-server) are blocked. Progress goes to stderr.
// Headless by default, at 1x (BENCH_DPR=2 for 2x) on software rendering; BENCH_GPU=1 runs it on the GPU (ANGLE on
// Metal, macOS). --headed
// opens Google Chrome in a visible window at the display's own pixel ratio and refresh rate, on the GPU unless BENCH_SW=1.
// Frames come from a Chrome trace, one per vsync: fresh (the live chart moved on screen), stale (the screen updated
// without the main thread's update), dropped (nothing presented for a vsync that had something to show).
// cpu is from the same trace: CPU time, which other work on the machine sways far less than frame counts.
//
// To compare with #1099 unchanged, serve a copy of its commit with this branch's page over it, and run both by turns:
//   git archive 756d9fcc angular-client | tar x -C <copy>; cp -R src/pages/overlay-bench <copy>/angular-client/src/pages/
//   (cd <copy>/angular-client && npm ci && npx ng serve --port <other port>)
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';

const WARM_UP_MS = 5_000;
/** The scrolling scenarios' window, which live lines have to fill first. */
const SCROLL_WINDOW_S = 30;
const SCROLL_WARM_UP_MS = 35_000;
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
const target = args.find((arg) => !arg.startsWith('--')) ?? 'http://localhost:4203';
const benchUrl = new URL(target.includes('/overlay-bench') ? target : '/overlay-bench', target);
const only = args
  .find((arg) => arg.startsWith('--only='))
  ?.slice('--only='.length)
  .split(',');
const scroll = { params: { window: SCROLL_WINDOW_S }, warmUpMs: SCROLL_WARM_UP_MS };
const swing = { ...scroll, params: { ...scroll.params, swing: 1 } };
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
  ...(args.includes('--scroll')
    ? [
        { name: 'S', saved: 1, ...scroll },
        { name: 'S0', saved: 0, ...scroll },
        { name: 'W', saved: 1, ...swing },
        { name: 'W0', saved: 0, ...swing },
        { name: 'G', saved: 1, ...scroll, gestures: true },
        { name: 'G0', saved: 0, ...scroll, gestures: true }
      ]
    : [])
].filter(({ name }) => !only || only.includes(name));

/** Pans, zooms and resets the graph with the mouse, as someone looking back at a moment would, until `until`. */
async function useMouse(page, until) {
  const { x, y, width, height } = await page.locator('graph canvas[role="img"]').boundingBox();
  const middle = { x: x + width / 2, y: y + height / 2 };
  while (Date.now() < until) {
    await page.mouse.move(middle.x - 200, middle.y);
    await page.keyboard.down('Shift');
    await page.mouse.down();
    for (let dx = 0; dx <= 400; dx += 8) {
      await page.mouse.move(middle.x - 200 + dx, middle.y);
      await page.waitForTimeout(12);
    }
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await page.waitForTimeout(400);
    await page.keyboard.down('Control');
    for (let notch = 0; notch < 6; notch++) {
      await page.mouse.wheel(0, notch < 3 ? -100 : 100);
      await page.waitForTimeout(120);
    }
    await page.keyboard.up('Control');
    await page.waitForTimeout(400);
    await page.mouse.dblclick(middle.x, middle.y);
    await page.waitForTimeout(2_000);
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
  const measure = { frames: [], longTasks: [], stopped: false };
  window.__benchMeasure = measure;
  window.__benchChanges.length = 0;
  window.overlayBench.savedLayerStats?.(true);
  measure.observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) measure.longTasks.push(entry.duration);
  });
  measure.observer.observe({ type: 'longtask' });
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
function framesFromTrace(events, seconds) {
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

/** A task a thread ran, with its CPU time. */
const isTask = ({ name, ph, tdur }) => name === 'RunTask' && ph === 'X' && tdur !== undefined;

/**
 * CPU time (ms) spent on the page while measuring. frame: each main-thread frame, from its animation callbacks to its
 * commit, where a canvas is rasterized without a GPU; perFrame: all the main thread's work, idle work included, over
 * those frames; longestTask: the longest the main thread was held up at once; compositor and gpu: those threads' work
 * per frame.
 */
function cpuFromTrace(events) {
  const threads = new Map(events.filter((e) => e.name === 'thread_name').map((e) => [`${e.pid}:${e.tid}`, e.args.name]));
  const threadOf = (e) => threads.get(`${e.pid}:${e.tid}`) ?? '';
  const busyMs = (list) => list.reduce((sum, { tdur }) => sum + tdur / 1000, 0);
  const tasks = events.filter(isTask);
  const byPid = Object.groupBy(
    tasks.filter((e) => threadOf(e) === 'CrRendererMain'),
    ({ pid }) => pid
  );
  const [main] = Object.values(byPid).sort((a, b) => busyMs(b) - busyMs(a));
  const frames = events.filter((e) => e.name === 'ProxyMain::BeginMainFrame' && e.pid === main[0].pid && e.tdur);
  const sorted = frames.map(({ tdur }) => tdur / 1000).sort((a, b) => a - b);
  const round = (ms) => Math.round(ms * 100) / 100;
  const at = (p) => round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]);
  const perFrame = (name) => round(busyMs(tasks.filter((e) => threadOf(e).startsWith(name))) / frames.length);
  return {
    frame: { count: frames.length, p50: at(0.5), p95: at(0.95), max: at(1) },
    perFrame: round(busyMs(main) / frames.length),
    longestTask: round(Math.max(...main.map(({ tdur }) => tdur)) / 1000),
    compositor: perFrame('VizCompositorThread'),
    gpu: perFrame('CrGpuMain')
  };
}
const output = { url: benchUrl.origin, renderer: null, scenarios: {} };
try {
  for (const scenario of scenarios) {
    const context = await browser.newContext(
      headed
        ? { viewport: null }
        : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: Number(process.env.BENCH_DPR ?? 1) }
    );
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
    url.searchParams.set('saved', String(scenario.saved));
    for (const [name, value] of Object.entries(scenario.params ?? {})) url.searchParams.set(name, String(value));
    console.error(`[${scenario.name}] ${url}`);
    await page.goto(url.href);
    await page.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 120_000 });
    output.renderer ??= await page.evaluate(webglRenderer);
    await page.evaluate(startDriver, scenario.driver ?? null);
    await page.waitForTimeout(scenario.warmUpMs ?? WARM_UP_MS);
    await browser.startTracing(page, {
      categories: [
        'disabled-by-default-devtools.timeline.frame',
        'disabled-by-default-devtools.timeline',
        'benchmark',
        'devtools.timeline',
        '__metadata'
      ]
    });
    await page.evaluate(startMeasure);
    const measuredFrom = Date.now();
    const until = measuredFrom + MEASURE_MS;
    if (scenario.gestures) await useMouse(page, until);
    await page.waitForTimeout(Math.max(0, until - Date.now()));
    // A round of mouse gestures is finished, so it can run over
    const seconds = (Date.now() - measuredFrom) / 1000;
    const result = await page.evaluate(stopMeasure, { slowFrameMs: SLOW_FRAME_MS, afterChangeMs: AFTER_CHANGE_MS });
    const trace = JSON.parse((await browser.stopTracing()).toString());
    const events = trace.traceEvents ?? trace;
    result.frames = framesFromTrace(events, seconds);
    result.cpu = cpuFromTrace(events);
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
