// The saved-graphs benchmark (#1138): opens /saved-graphs-bench in headless Chromium with 1, 3, 5 and 10 saved graphs
// open, each 1.2M points (10 topics, 100 Hz, 20 minutes), from this branch's files and from #861's JSON, and prints one
// JSON object: stored size, time to open, browser memory, and the delay of zooms made with the mouse.
//
//   node bench/saved-graphs.mjs <url> [--graphs 1,3,5,10] [--format file,json]
//
// <url> is the client's origin (http://localhost:4222). Runs headless at 1x on software rendering, in a new browser
// profile so the graphs are read from disk, with ten live topics plotting at 100 Hz. Requests to other origins (a local
// scylla-server) are blocked. Progress goes to stderr. Each case is a new tab:
//   saveMs     writing one graph and storing it, on the main thread
//   openMs     opening each graph, one after another: reading it and, for JSON, parsing it
//   drawnMs    from opening the first graph to all of them being drawn in the detail the view needs
//   heapMB     the tab's JavaScript heap after garbage collection, typed arrays included, less an empty graph's
//   processMB  the tab's process (resident memory), which also counts canvases and garbage not yet returned
//   zoomIn     from letting go of a drag-zoom to the frame that shows it: `first` in the best detail loaded, `full` in
//              all the detail the view needs. The median and slowest of ROUNDS rounds of three drags, each 5x closer
//   zoomOut    the same for the double-click that goes back to the whole 20 minutes, after each round
//   check      zoomed all the way in, the points on screen against the Runs saved; and one whole graph read back
import { execFileSync, execSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROUNDS = 5;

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
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback).split(',');
const origin = new URL(args.find((arg) => arg.startsWith('http')) ?? 'http://localhost:4222').origin;
const counts = option('--graphs', '1,3,5,10').map(Number);
const formats = option('--format', 'file,json');

const round = (value, places = 1) => Math.round(value * 10 ** places) / 10 ** places;
const mb = (bytes) => round(bytes / 1e6);
const summary = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return { median: round(sorted[sorted.length >> 1]), max: round(sorted.at(-1)) };
};

const { chromium } = await loadPlaywright();
const profile = mkdtempSync(join(tmpdir(), 'saved-graphs-bench-'));
const context = await chromium.launchPersistentContext(profile, {
  headless: true,
  viewport: { width: 1440, height: 900 },
  args: ['--use-mock-keychain', '--enable-precise-memory-info']
});
// Synthetic data only: cut the app shell off from any backend on this machine
await context.route(
  (url) => url.origin !== origin,
  (route) => route.abort()
);
await context.routeWebSocket(/\/socket\.io\//, (ws) => ws.close());

/** The biggest renderer process of this browser, which is the one page open. */
function processBytes() {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,command='], { encoding: 'utf8', maxBuffer: 64e6 })
    .split('\n')
    .map((line) => line.trim().split(/\s+/));
  // Only the browser's main process carries the profile's path; its renderers are its children
  const main = rows.find(
    (row) => row.includes(`--user-data-dir=${profile}`) && !row.some((arg) => arg.startsWith('--type='))
  );
  const renderers = rows.filter((row) => row[1] === main?.[0] && row.includes('--type=renderer'));
  return 1024 * Math.max(0, ...renderers.map(([, , rss]) => Number(rss)));
}

async function openPage(graphs, format, until = 'ready') {
  const page = await context.newPage();
  const failed = new Promise((resolve) => page.once('pageerror', resolve));
  await page.goto(`${origin}/saved-graphs-bench?graphs=${graphs}&format=${format}`);
  const ready = page.waitForFunction((state) => document.body.dataset[state] === '1', until, { timeout: 600_000 });
  const error = await Promise.race([failed, ready.then(() => null)]);
  if (!error) return page;
  // Chromium sometimes fails to read a 28 MB JSON file back from IndexedDB (ten in a row, mostly); a later try works
  console.error(`page error, trying again: ${error.message}`);
  ready.catch(() => {});
  await page.close();
  return openPage(graphs, format, until);
}

async function memory(page) {
  const session = await context.newCDPSession(page);
  for (let i = 0; i < 3; i++) await session.send('HeapProfiler.collectGarbage');
  await page.waitForTimeout(500);
  const heap = await page.evaluate(() => performance.memory.usedJSHeapSize);
  return { heap, process: processBytes() };
}

/** In the page: times the next zoom, from the event that makes it to the frames that show it. */
function timeZoom(event) {
  const bench = window.savedGraphsBench;
  window.__zoom = new Promise((resolve) => {
    addEventListener(
      event,
      ({ timeStamp }) => {
        const before = bench.lastDraw().draws;
        let first;
        let quiet = 0;
        let draws = before;
        let full;
        const frame = (time) => {
          const now = bench.lastDraw().draws;
          // Asked for after the redraw's own frame, so by now that one has been painted
          if (now !== draws) {
            draws = now;
            full = undefined;
            quiet = 0;
          } else if (draws !== before) {
            first ??= time - timeStamp;
            full ??= time - timeStamp;
            if (bench.settled()) quiet++;
          }
          if (quiet >= 5) resolve({ first, full });
          else requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      },
      { once: true, capture: true }
    );
  });
}

/** Drags over the middle fifth of the plot, a 5x zoom, and times it. */
async function dragZoom(page) {
  const box = await page.locator('graph canvas:not([data-layer])').boundingBox();
  await page.evaluate(timeZoom, 'mouseup');
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.42, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.62, y, { steps: 5 });
  await page.mouse.up();
  return page.evaluate(() => window.__zoom);
}

/** Double-clicks the plot, back to the whole graph, and times it. */
async function resetZoom(page) {
  await page.evaluate(timeZoom, 'dblclick');
  await page.locator('graph canvas:not([data-layer])').dblclick();
  return page.evaluate(() => window.__zoom);
}

const times = (zooms) => ({ first: summary(zooms.map(({ first }) => first)), full: summary(zooms.map(({ full }) => full)) });

const output = { origin, headless: true, saveMs: {}, cases: {} };
try {
  for (const format of formats) {
    console.error(`saving ${Math.max(...counts)} graphs as ${format}`);
    const page = await openPage(Math.max(...counts), format, 'saved');
    const saves = await page.evaluate(() => performance.getEntriesByName('saved').map(({ duration }) => duration));
    output.saveMs[format] = summary(saves);
    await page.close();
  }
  const empty = await openPage(0, 'json');
  const base = await memory(empty);
  await empty.close();
  output.emptyGraph = { heapMB: mb(base.heap), processMB: mb(base.process) };

  for (const format of formats) {
    for (const graphs of counts) {
      console.error(`${format} x${graphs}`);
      const page = await openPage(graphs, format);
      const { stored, openMs, drawnMs } = await page.evaluate(() => {
        const { stored, openMs, drawnMs } = window.savedGraphsBench;
        return { stored, openMs, drawnMs };
      });
      const opened = await memory(page);
      const zoomsIn = [];
      const zoomsOut = [];
      for (let i = 0; i < ROUNDS; i++) {
        if (i > 0) zoomsOut.push(await resetZoom(page));
        for (let drag = 0; drag < 3; drag++) zoomsIn.push(await dragZoom(page));
      }
      const zoomed = await memory(page);
      const { drawn, saved } = await page.evaluate(() => window.savedGraphsBench.lastDraw());
      const result = {
        storedMB: mb(stored.reduce((sum, bytes) => sum + bytes, 0)),
        openMs: summary(openMs),
        drawnMs: round(drawnMs),
        heapMB: mb(opened.heap - base.heap),
        heapZoomedMB: mb(zoomed.heap - base.heap),
        processMB: mb(opened.process),
        zoomIn: times(zoomsIn),
        zoomOut: times(zoomsOut),
        check: { drawn, saved, ...(await page.evaluate(() => window.savedGraphsBench.check())) }
      };
      if (format === 'file' && graphs === counts[0]) {
        result.checkWholeGraph = await page.evaluate(() => window.savedGraphsBench.checkAll(0));
      }
      console.error(JSON.stringify(result));
      output.cases[`${format} x${graphs}`] = result;
      await page.close();
    }
  }
} finally {
  await context.close();
  rmSync(profile, { recursive: true, force: true });
}
console.log(JSON.stringify(output, null, 2));
