// What the graph-overlay benchmarks share: launching the browser, opening /overlay-bench on synthetic data only, and
// measuring its frames.
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';

/** A frame over this missed the 60 Hz deadline at least once. */
const SLOW_FRAME_MS = 20;
/** How long after a zoom or pan its frames count towards afterChange. */
const AFTER_CHANGE_MS = 250;
export const MEASURE_ARGS = { slowFrameMs: SLOW_FRAME_MS, afterChangeMs: AFTER_CHANGE_MS };
export const TRACE_CATEGORIES = ['disabled-by-default-devtools.timeline.frame', 'benchmark', 'devtools.timeline'];

/** Playwright isn't a dependency of the client; use a global install when the client doesn't have it. */
async function loadPlaywright() {
  try {
    return await import('playwright');
  } catch {
    const root = execSync('npm root -g', { encoding: 'utf8' }).trim();
    return createRequire(`${root}/`)('playwright');
  }
}

// Headed: BENCH_SW=1 turns the GPU off (software compositing, SwiftShader for WebGL), and occluded-window throttling
// is off so a covered window keeps drawing.
export async function launchBrowser({ headed }) {
  const { chromium } = await loadPlaywright();
  return chromium.launch(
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
}

/** Opens the bench page with these query parameters and waits until it is plotting. */
export async function openBench(browser, benchUrl, { name, headed, params }) {
  const context = await browser.newContext({ viewport: headed ? null : { width: 1440, height: 900 } });
  // Synthetic data only: cut the app shell off from any backend running on this machine, whose live topics would
  // load the main thread unevenly across scenarios. The dev server (same origin) still serves the client.
  await context.route(
    (url) => url.origin !== benchUrl.origin,
    (route) => route.abort()
  );
  await context.routeWebSocket(/\/socket\.io\//, (ws) => ws.close());
  const page = await context.newPage();
  page.on('pageerror', (error) => console.error(`[${name}] page error: ${error.message}`));
  const url = new URL(benchUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  console.error(`[${name}] ${url}`);
  await page.goto(url.href);
  await page.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 120_000 });
  return { context, page };
}

/** In the page: starts recording frames and long tasks, and clears what came before. */
export function startMeasure() {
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
export function stopMeasure({ slowFrameMs, afterChangeMs }) {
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

/**
 * Frames the page's compositor reported in the trace (the PipelineReporter events behind DevTools' frames track), one
 * per vsync. A vsync can carry two reporters when the main thread's update is pipelined into the next frame (one
 * PRESENTED_PARTIAL, one PRESENTED_ALL); it counts once, as fresh if any reporter presented the main thread's update.
 * fresh: the screen showed new main-thread content (the live chart moved); stale: the screen updated without it;
 * dropped: nothing was presented for a vsync that had something to show; idle: nothing new to show.
 */
export function framesFromTrace(buffer, seconds) {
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
