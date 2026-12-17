// Saved-graph overlay benchmark (#842 spikes #1090-#1093): frame pacing, long tasks and heap of the dev-only
// /overlay-bench page, live alone and with the saved layer, still and while zooming and panning.
//
//   node bench/overlay-bench.mjs http://localhost:4204/overlay-bench [extra Chromium flags...]
//
// Prints one JSON object. Env: BENCH_CHANNEL=chromium runs full Chromium's headless mode instead of the headless
// shell; BENCH_WARMUP_MS / BENCH_MEASURE_MS shorten the 5 s / 30 s phases for a quick check; BENCH_ONLY=B,C runs
// only those scenarios.
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const [url, ...extraArgs] = process.argv.slice(2);
if (!url) {
  console.error('usage: node bench/overlay-bench.mjs <overlay-bench url> [extra Chromium flags...]');
  process.exit(2);
}
const WARMUP_MS = Number(process.env.BENCH_WARMUP_MS ?? 5000);
const MEASURE_MS = Number(process.env.BENCH_MEASURE_MS ?? 30000);

/** Playwright from the project if it has it, else the global install. */
async function loadPlaywright() {
  try {
    return await import('playwright');
  } catch {
    const root = execSync('npm root -g', { encoding: 'utf8' }).trim();
    return createRequire(join(root, 'noop.js'))('playwright');
  }
}

const SCENARIOS = {
  A: { saved: 0, motion: 'none' },
  B: { saved: 1, motion: 'none' },
  C: { saved: 1, motion: 'zoomPan' },
  // Extras, beyond the shared contract: a drag-like pan every frame, without and with the saved layer
  D0: { saved: 0, motion: 'dragPan' },
  D: { saved: 1, motion: 'dragPan' }
};

/** Runs in the page: starts the scenario's motion, warms up, then measures frames and long tasks. */
async function measure({ warmupMs, measureMs, motion }) {
  const bench = window.overlayBench;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let moving = true;
  if (motion === 'zoomPan') {
    bench.zoom(2);
    // Earlier first: the zoom keeps the saved graph's start, where the live lines grow, so they stay in view
    let direction = -1;
    const pan = () => {
      if (!moving) return;
      bench.pan(direction * 60000);
      direction = -direction;
      setTimeout(pan, 2000);
    };
    setTimeout(pan, 2000);
  } else if (motion === 'dragPan') {
    // 1 s of x per frame, turning round every 2 s, as a steady shift-drag would; earlier first, as above
    bench.zoom(2);
    const started = performance.now();
    const step = (t) => {
      if (!moving) return;
      bench.pan(Math.floor((t - started) / 2000) % 2 ? 1000 : -1000);
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  await sleep(warmupMs);

  const intervals = [];
  const longTasks = { count: 0, totalMs: 0 };
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      longTasks.count++;
      longTasks.totalMs += entry.duration;
    }
  });
  observer.observe({ type: 'longtask' });
  const before = bench.stats();
  let previous;
  let measuring = true;
  const frame = (t) => {
    if (previous !== undefined) intervals.push(t - previous);
    previous = t;
    if (measuring) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  await sleep(measureMs);
  measuring = false;
  moving = false;
  observer.disconnect();
  const after = bench.stats();

  const sorted = [...intervals].sort((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  const round = (n) => Math.round(n * 100) / 100;
  const layer = after.savedLayer;
  return {
    frames: intervals.length,
    frameMs: { p50: round(at(0.5)), p95: round(at(0.95)), max: round(sorted.at(-1)) },
    framesOver20ms: intervals.filter((ms) => ms > 20).length,
    longTasks: { count: longTasks.count, totalMs: round(longTasks.totalMs) },
    usedJSHeapMB: round(performance.memory.usedJSHeapSize / 2 ** 20),
    liveValuesPerSecond: Math.round(((after.liveValues - before.liveValues) * 1000) / measureMs),
    savedLayer: layer && {
      points: layer.points,
      uploadMs: round(layer.uploadMs),
      redraws: layer.draws - before.savedLayer.draws,
      redrawMainThreadMs: round(layer.drawMs - before.savedLayer.drawMs)
    }
  };
}

/** Runs in the page: the GPU WebGL renders on, as WEBGL_debug_renderer_info names it. */
function webglRenderer() {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return 'no WebGL2';
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
}

const { chromium } = await loadPlaywright();
const args = ['--use-mock-keychain', '--enable-precise-memory-info', ...extraArgs];
const browser = await chromium.launch({ headless: true, args, channel: process.env.BENCH_CHANNEL || undefined });
const result = {
  url,
  args,
  channel: process.env.BENCH_CHANNEL || 'chromium-headless-shell',
  warmupMs: WARMUP_MS,
  measureMs: MEASURE_MS
};
try {
  const only = process.env.BENCH_ONLY?.split(',');
  for (const [name, { saved, motion }] of Object.entries(SCENARIOS)) {
    if (only && !only.includes(name)) continue;
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`${url}${url.includes('?') ? '&' : '?'}saved=${saved}`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 60000 });
    result.renderer ??= await page.evaluate(webglRenderer);
    const measured = await page.evaluate(measure, { warmupMs: WARMUP_MS, measureMs: MEASURE_MS, motion });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('HeapProfiler.collectGarbage');
    measured.usedJSHeapAfterGcMB = await page.evaluate(
      () => Math.round((performance.memory.usedJSHeapSize / 2 ** 20) * 100) / 100
    );
    result[name] = { saved, motion, ...measured };
    await page.close();
  }
} finally {
  await browser.close();
}
console.log(JSON.stringify(result, null, 2));
