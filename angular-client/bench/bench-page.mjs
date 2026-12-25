// What the overlay-bench page's benchmarks share: loading Playwright, opening the page and counting frames.
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';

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
 * Headless Chromium, or, headed, Google Chrome. Headed, BENCH_SW=1 turns the GPU off (software compositing, SwiftShader
 * for WebGL), and occluded-window throttling is off so a covered window keeps drawing.
 */
export async function launchBrowser(headed) {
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

/** Opens the bench page with the given query params, in a context of its own, once its first saved graph is drawn. */
export async function openBench(browser, benchUrl, params, headed, name, deviceScaleFactor = 1) {
  const context = await browser.newContext(
    headed ? { viewport: null } : { viewport: { width: 1440, height: 900 }, deviceScaleFactor }
  );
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
  return page;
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
