// The graph-overlay benchmark (#842's spikes): opens /overlay-bench in Chromium for each scenario, measures frame
// pacing, frames drawn, long tasks and heap in the page, and prints one JSON object.
//
//   node bench/overlay-bench.mjs <url> [--extra] [--nudge] [--headed]
//
// <url> is the client's origin (http://localhost:4203) or its /overlay-bench URL. Scenarios: A without the saved
// layer; B with it; C with it, zoomed 2x then panned -60 s / +60 s alternately every 2 s. --extra adds D, zoomed 2x
// then panned 1 s every frame, turning every 2 s, as a continuous shift-drag would, and controls C0 and D0: C and D
// without the saved layer, for the live chart's own cost of a zoom or pan. --nudge adds N, B with an arrow key held
// down on the saved graph's offset (#1136), at a keyboard's 30 repeats a second and turning every 2 s, and NR, the same
// on the shorter pair of Runs (?runs=clean). Each runs 5 s of warm-up, then 30 s measured. Requests to other origins (a
// local scylla-server) are blocked. Progress goes to stderr.
// Headless by default, at 1x on software rendering; BENCH_GPU=1 runs it on the GPU (ANGLE on Metal, macOS). --headed
// opens Google Chrome in a visible window at the display's own pixel ratio and refresh rate, on the GPU unless BENCH_SW=1.
// Frames come from a Chrome trace, one per vsync: fresh (the live chart moved on screen), stale (the screen updated
// without the main thread's update), dropped (nothing presented for a vsync that had something to show).
import { launch, openBench } from './browser.mjs';

const WARM_UP_MS = 5_000;
const MEASURE_MS = 30_000;
/** A frame over this missed the 60 Hz deadline at least once. */
const SLOW_FRAME_MS = 20;
/** How long after a zoom or pan its frames count towards afterChange. */
const AFTER_CHANGE_MS = 250;

/** How often a held key repeats. */
const KEY_REPEAT_MS = 33;

const args = process.argv.slice(2);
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
  ...(args.includes('--nudge')
    ? [
        { name: 'N', saved: 1, driver: 'nudge' },
        { name: 'NR', runs: 'clean', driver: 'nudge' }
      ]
    : [])
];

/** In the page: zooms and pans as the scenario says, noting when each change happened. */
function startDriver(driver) {
  const changes = [];
  window.__benchChanges = changes;
  if (!driver) return;
  if (driver === 'nudge') {
    // Its keys are pressed from outside the page (see holdArrowKeys)
    window.addEventListener('keydown', () => changes.push(performance.now()), true);
    return;
  }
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

/** Holds an arrow key down with real key events, turning every 2 s so the saved graph stays about where it was. */
function holdArrowKeys(page) {
  let held = true;
  const holding = (async () => {
    await page.getByRole('button', { name: '+0.1 s' }).focus();
    for (let key = 'ArrowRight'; held; key = key === 'ArrowRight' ? 'ArrowLeft' : 'ArrowRight') {
      const until = Date.now() + 2_000;
      while (held && Date.now() < until) {
        const next = Date.now() + KEY_REPEAT_MS;
        // Pressed again without being let go, which the page sees as a repeat
        await page.keyboard.down(key);
        await new Promise((resolve) => setTimeout(resolve, Math.max(0, next - Date.now())));
      }
      await page.keyboard.up(key);
    }
  })();
  return async () => {
    held = false;
    await holding;
  };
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

const headed = args.includes('--headed');
const browser = await launch({ headed });

/**
 * Frames the page's compositor reported in the trace (the PipelineReporter events behind DevTools' frames track), one
 * per vsync. A vsync can carry two reporters when the main thread's update is pipelined into the next frame (one
 * PRESENTED_PARTIAL, one PRESENTED_ALL); it counts once, as fresh if any reporter presented the main thread's update.
 * fresh: the screen showed new main-thread content (the live chart moved); stale: the screen updated without it;
 * dropped: nothing was presented for a vsync that had something to show; idle: nothing new to show.
 */
function framesFromTrace(buffer) {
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
  const seconds = MEASURE_MS / 1000;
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
const output = { url: benchUrl.origin, renderer: null, scenarios: {} };
try {
  for (const scenario of scenarios) {
    const url = new URL(benchUrl);
    if (scenario.runs) url.searchParams.set('runs', scenario.runs);
    else url.searchParams.set('saved', String(scenario.saved));
    const { context, page } = await openBench(browser, url, { headed, name: scenario.name });
    output.renderer ??= await page.evaluate(webglRenderer);
    await page.evaluate(startDriver, scenario.driver ?? null);
    const letGo = scenario.driver === 'nudge' ? holdArrowKeys(page) : undefined;
    await page.waitForTimeout(WARM_UP_MS);
    await browser.startTracing(page, {
      categories: ['disabled-by-default-devtools.timeline.frame', 'benchmark', 'devtools.timeline']
    });
    await page.evaluate(startMeasure);
    await page.waitForTimeout(MEASURE_MS);
    const result = await page.evaluate(stopMeasure, { slowFrameMs: SLOW_FRAME_MS, afterChangeMs: AFTER_CHANGE_MS });
    result.frames = framesFromTrace(await browser.stopTracing());
    await letGo?.();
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
