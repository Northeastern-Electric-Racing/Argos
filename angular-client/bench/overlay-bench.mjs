// The graph-overlay benchmark (#842's spikes): opens /overlay-bench in Chromium for each scenario, measures frame
// pacing, frames drawn, long tasks and heap in the page, and prints one JSON object.
//
//   node bench/overlay-bench.mjs <url> [--extra] [--headed]
//
// <url> is the client's origin (http://localhost:4203) or its /overlay-bench URL. Scenarios: A without the saved
// layer; B with it; C with it, zoomed 2x then panned -60 s / +60 s alternately every 2 s. --extra adds D, zoomed 2x
// then panned 1 s every frame, turning every 2 s, as a continuous shift-drag would, and controls C0 and D0: C and D
// without the saved layer, for the live chart's own cost of a zoom or pan. Each runs 5 s of warm-up, then 30 s
// measured. Requests to other origins (a local scylla-server) are blocked. Progress goes to stderr.
// Headless by default, at 1x on software rendering; BENCH_GPU=1 runs it on the GPU (ANGLE on Metal, macOS). --headed
// opens Google Chrome in a visible window at the display's own pixel ratio and refresh rate, on the GPU unless BENCH_SW=1.
// Frames come from a Chrome trace, one per vsync: fresh (the live chart moved on screen), stale (the screen updated
// without the main thread's update), dropped (nothing presented for a vsync that had something to show).
import {
  framesFromTrace,
  launchBrowser,
  MEASURE_ARGS,
  openBench,
  startMeasure,
  stopMeasure,
  TRACE_CATEGORIES
} from './lib.mjs';

const WARM_UP_MS = 5_000;
const MEASURE_MS = 30_000;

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
    : [])
];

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

/** In the page: the WebGL renderer, so the numbers can be read as GPU or software rendering. */
function webglRenderer() {
  const gl = document.createElement('canvas').getContext('webgl');
  if (!gl) return 'no WebGL';
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
}

const headed = args.includes('--headed');
const browser = await launchBrowser({ headed });

const output = { url: benchUrl.origin, renderer: null, scenarios: {} };
try {
  for (const scenario of scenarios) {
    const { context, page } = await openBench(browser, benchUrl, {
      name: scenario.name,
      headed,
      params: { saved: scenario.saved }
    });
    output.renderer ??= await page.evaluate(webglRenderer);
    await page.evaluate(startDriver, scenario.driver ?? null);
    await page.waitForTimeout(WARM_UP_MS);
    await browser.startTracing(page, { categories: TRACE_CATEGORIES });
    await page.evaluate(startMeasure);
    await page.waitForTimeout(MEASURE_MS);
    const result = await page.evaluate(stopMeasure, MEASURE_ARGS);
    result.frames = framesFromTrace(await browser.stopTracing(), MEASURE_MS / 1000);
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
