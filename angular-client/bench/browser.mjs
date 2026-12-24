// What the overlay benchmarks share: launching Chromium or visible Chrome, cutting it off from any backend, and
// counting frames from a Chrome trace.
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';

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

/**
 * Headless Chromium at 1x on software rendering (BENCH_GPU=1: on the GPU), or, headed, Google Chrome in a visible
 * window on the GPU (BENCH_SW=1: software compositing, SwiftShader for WebGL), with occluded-window throttling off so
 * a covered window keeps drawing.
 */
export async function launchBrowser(headed) {
  const { chromium } = await loadPlaywright();
  const args = ['--use-mock-keychain', '--enable-precise-memory-info'];
  if (!headed) {
    if (process.env.BENCH_GPU) args.push('--enable-gpu', '--use-angle=metal', '--ignore-gpu-blocklist');
    return chromium.launch({ headless: true, args });
  }
  args.push(
    '--window-size=1440,1000',
    '--window-position=0,0',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling'
  );
  if (process.env.BENCH_SW) args.push('--disable-gpu', '--enable-unsafe-swiftshader');
  return chromium.launch({ channel: 'chrome', headless: false, args });
}

/**
 * Synthetic data only: cuts the app shell off from any backend running on this machine, whose live topics would load
 * the main thread unevenly. The dev server (same origin) still serves the client.
 */
export async function isolate(context, origin) {
  await context.route(
    (url) => url.origin !== origin,
    (route) => route.abort()
  );
  await context.routeWebSocket(/\/socket\.io\//, (ws) => ws.close());
}

/**
 * Frames the page's compositor reported in the trace (the PipelineReporter events behind DevTools' frames track), one
 * per vsync. A vsync can carry two reporters when the main thread's update is pipelined into the next frame (one
 * PRESENTED_PARTIAL, one PRESENTED_ALL); it counts once, as fresh if any reporter presented the main thread's update.
 * fresh: the screen showed new main-thread content (the live chart moved); stale: the screen updated without it;
 * dropped: nothing was presented for a vsync that had something to show; idle: nothing new to show.
 */
export function framesFromTrace(buffer, measuredMs) {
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
  const seconds = measuredMs / 1000;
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
