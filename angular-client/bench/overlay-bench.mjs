// Graph-overlay benchmark (#842): frame times, long tasks and JS heap on the dev-only /overlay-bench page, live
// plotting alone and under a saved graph. Prints one JSON object.
//
//   node bench/overlay-bench.mjs http://localhost:4201/overlay-bench
//
// Scenarios, each in a fresh page: 5 s warm-up, then 30 s measured.
//   A  saved=0  ten live topics at 100 Hz
//   B  saved=1  the same, over a 20-minute, ten-topic saved graph
//   C  saved=1  B, zoomed in 2x, then panned -60 s and +60 s alternately every 2 s
//
// Headless Chromium draws in software (SwiftShader) by default; OVERLAY_BENCH_GPU=1 asks it for the GPU (Metal on
// macOS). The printed renderer says which one a run got.
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const WARM_UP_MS = 5_000;
const MEASURE_MS = 30_000;
const PAN_EVERY_MS = 2_000;
const PAN_MS = 60_000;
/** A frame interval over this missed at least one 60 Hz frame. */
const DROPPED_FRAME_MS = 20;
const VIEWPORT = { width: 1280, height: 720 };

const SCENARIOS = {
  A: { saved: 0, zoomPan: false },
  B: { saved: 1, zoomPan: false },
  C: { saved: 1, zoomPan: true }
};

/** Playwright from this package's node_modules, or else from the global install. */
function loadPlaywright() {
  const require = createRequire(import.meta.url);
  try {
    return require('playwright');
  } catch {
    return require(join(execSync('npm root -g', { encoding: 'utf8' }).trim(), 'playwright'));
  }
}

/** The nearest-rank percentile of sorted values. */
const percentile = (sorted, q) => sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)];
const round = (ms) => Math.round(ms * 100) / 100;

/** In the page: records every requestAnimationFrame interval and long task until stopRecording. */
function startRecording() {
  const recording = { frames: [], longTasks: [], running: true };
  let last;
  const tick = (time) => {
    if (last !== undefined) recording.frames.push(time - last);
    last = time;
    if (recording.running) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  recording.observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) recording.longTasks.push(entry.duration);
  });
  recording.observer.observe({ type: 'longtask' });
  window.benchRecording = recording;
}

/** In the page: ends the recording and returns it, with the JS heap now. */
function stopRecording() {
  const recording = window.benchRecording;
  recording.running = false;
  for (const entry of recording.observer.takeRecords()) recording.longTasks.push(entry.duration);
  recording.observer.disconnect();
  return {
    frames: recording.frames,
    longTasks: recording.longTasks,
    usedJSHeapSize: performance.memory?.usedJSHeapSize ?? null
  };
}

/** In the page: zooms in, then pans back and forth through the graph's own zoom/pan path. */
function startZoomPan({ everyMs, panMs }) {
  window.overlayBench.zoom(2);
  // Earlier first: the zoom keeps the saved graph's start, where the live lines grow, so they stay in view
  let direction = -1;
  setInterval(() => {
    window.overlayBench.pan(direction * panMs);
    direction = -direction;
  }, everyMs);
}

/** In the page: the WebGL renderer, so a run shows whether it drew on the GPU or in software. */
function webglRenderer() {
  const gl = document.createElement('canvas').getContext('webgl');
  if (!gl) return null;
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
}

async function runScenario(browser, baseUrl, { saved, zoomPan }) {
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  try {
    const url = new URL(baseUrl);
    url.searchParams.set('saved', String(saved));
    await page.goto(url.href);
    await page.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 120_000 });
    if (zoomPan) await page.evaluate(startZoomPan, { everyMs: PAN_EVERY_MS, panMs: PAN_MS });
    await page.waitForTimeout(WARM_UP_MS);
    await page.evaluate(startRecording);
    await page.waitForTimeout(MEASURE_MS);
    const { frames, longTasks, usedJSHeapSize } = await page.evaluate(stopRecording);
    const sorted = [...frames].sort((a, b) => a - b);
    return {
      saved,
      zoomPan,
      frames: {
        count: frames.length,
        p50: round(percentile(sorted, 0.5)),
        p95: round(percentile(sorted, 0.95)),
        max: round(sorted.at(-1)),
        over20ms: frames.filter((ms) => ms > DROPPED_FRAME_MS).length
      },
      longTasks: { count: longTasks.length, totalMs: round(longTasks.reduce((sum, ms) => sum + ms, 0)) },
      usedJSHeapSize
    };
  } finally {
    await context.close();
  }
}

const baseUrl = process.argv[2];
if (!baseUrl) {
  console.error('Usage: node bench/overlay-bench.mjs <url of /overlay-bench>');
  process.exit(2);
}

const { chromium } = loadPlaywright();
// Each flag its own argument; the mock keychain keeps macOS from asking for the Chromium Safe Storage password
const gpuArgs = process.env.OVERLAY_BENCH_GPU === '1' ? ['--enable-gpu', '--use-angle=metal', '--ignore-gpu-blocklist'] : [];
const browser = await chromium.launch({
  headless: true,
  args: ['--use-mock-keychain', '--enable-precise-memory-info', ...gpuArgs]
});
try {
  const page = await browser.newPage();
  const renderer = await page.evaluate(webglRenderer);
  await page.close();
  const scenarios = {};
  for (const [name, scenario] of Object.entries(SCENARIOS)) {
    scenarios[name] = await runScenario(browser, baseUrl, scenario);
  }
  console.log(
    JSON.stringify(
      { url: baseUrl, renderer, viewport: VIEWPORT, warmUpMs: WARM_UP_MS, measureMs: MEASURE_MS, scenarios },
      null,
      2
    )
  );
} finally {
  await browser.close();
}
