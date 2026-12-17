// Graph-overlay benchmark (#842, spikes #1090-#1093): frame times, long tasks and JS heap on the dev-only
// /overlay-bench page, live plotting alone and over a saved graph. Prints one JSON object.
//
//   node bench/overlay-bench.mjs http://localhost:4202/overlay-bench
//
// Each scenario in a fresh page: 5 s warm-up, then 30 s measured.
//   A  saved=0  ten live topics at 100 Hz
//   B  saved=1  the same over a 20-minute, ten-topic saved graph
//   C  saved=1  B zoomed in 2x, then panned -60 s and +60 s alternately every 2 s
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const WARM_UP_MS = 5_000;
const MEASURE_MS = 30_000;
const PAN_EVERY_MS = 2_000;
const PAN_MS = 60_000;
/** A frame interval over this missed at least one 60 Hz frame. */
const SLOW_FRAME_MS = 20;
const VIEWPORT = { width: 1280, height: 720 };
const SCENARIOS = {
  A: { saved: 0, zoomPan: false },
  B: { saved: 1, zoomPan: false },
  C: { saved: 1, zoomPan: true }
};

/** Playwright from this package's node_modules, else from the global install (it isn't a client dependency). */
function loadPlaywright() {
  const require = createRequire(import.meta.url);
  try {
    return require('playwright');
  } catch {
    return require(join(execSync('npm root -g', { encoding: 'utf8' }).trim(), 'playwright'));
  }
}

/** In the page: records requestAnimationFrame intervals and long tasks, and counts saved-layer redraws from now. */
function startRecording() {
  const recording = { frames: [], longTasks: [], running: true, drawsBefore: window.overlayBench.layerDraws.length };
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

/** In the page: ends the recording, with the JS heap and the saved-layer redraws made while it ran. */
function stopRecording() {
  const recording = window.benchRecording;
  recording.running = false;
  recording.longTasks.push(...recording.observer.takeRecords().map((entry) => entry.duration));
  recording.observer.disconnect();
  return {
    frames: recording.frames,
    longTasks: recording.longTasks,
    usedJSHeapSize: performance.memory?.usedJSHeapSize ?? null,
    layerDraws: window.overlayBench.layerDraws.slice(recording.drawsBefore)
  };
}

/** In the page: zooms in 2x, then pans back and forth through the live chart's zoom plugin. */
function startZoomPan({ everyMs, panMs }) {
  window.overlayBench.zoom(2);
  // Earlier first: the zoom keeps the saved graph's start, where the live lines grow, so they stay in view
  let direction = -1;
  setInterval(() => {
    window.overlayBench.pan(direction * panMs);
    direction = -direction;
  }, everyMs);
}

/** In the page: the WebGL renderer, which tells a GPU run from a software one. */
function webglRenderer() {
  const gl = document.createElement('canvas').getContext('webgl');
  if (!gl) return null;
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
}

const percentile = (sorted, q) => sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)] ?? null;
const round = (ms) => (ms === null || ms === undefined ? null : Math.round(ms * 100) / 100);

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
    const { frames, longTasks, usedJSHeapSize, layerDraws } = await page.evaluate(stopRecording);
    const sorted = [...frames].sort((a, b) => a - b);
    return {
      saved,
      zoomPan,
      frames: {
        count: frames.length,
        p50: round(percentile(sorted, 0.5)),
        p95: round(percentile(sorted, 0.95)),
        max: round(sorted.at(-1)),
        over20ms: frames.filter((ms) => ms > SLOW_FRAME_MS).length
      },
      longTasks: { count: longTasks.length, totalMs: round(longTasks.reduce((sum, ms) => sum + ms, 0)) },
      usedJSHeapSize,
      // Specific to #1091: the saved layer should redraw on zoom and pan only, never on a live frame
      savedLayerRedraws: {
        count: layerDraws.length,
        meanMs: round(layerDraws.length ? layerDraws.reduce((sum, ms) => sum + ms, 0) / layerDraws.length : null),
        maxMs: round(layerDraws.length ? Math.max(...layerDraws) : null)
      }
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
const browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain', '--enable-precise-memory-info'] });
try {
  const page = await browser.newPage();
  const renderer = await page.evaluate(webglRenderer);
  await page.close();
  const scenarios = {};
  for (const [name, scenario] of Object.entries(SCENARIOS)) {
    scenarios[name] = await runScenario(browser, baseUrl, scenario);
  }
  const result = { url: baseUrl, renderer, viewport: VIEWPORT, warmUpMs: WARM_UP_MS, measureMs: MEASURE_MS, scenarios };
  console.log(JSON.stringify(result, null, 2));
} finally {
  await browser.close();
}
