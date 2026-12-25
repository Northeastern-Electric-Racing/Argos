// The graph-storage benchmark (#842's spikes): opens /graph-storage-bench in headless Chromium with 1, 3, 5 and 10 saved
// graphs of 1.2M points each (10 topics, 100 Hz, 20 minutes, noisy), kept on the browser's disk (#1139) or read into
// memory from #861's JSON, and prints one JSON object: stored size, time to open, browser memory and zoom delay.
//
//   node bench/graph-storage-bench.mjs <url> [--graphs 1,3,5,10] [--stores disk,json] [--repeat 3] [--profile <dir>]
//
// <url> is the client's origin (http://localhost:4223). It first saves the graphs into a new browser profile (kept
// in --profile, to skip that next time), then measures each store and count in a browser of its own:
//   open      from releasing the mouse on the Open button to every graph drawn in full on screen; once per --repeat
//   memory    after a garbage collection: JS heap with the ArrayBuffers it holds, and the memory of the tab's process and
//             of the whole browser as macOS counts it (footprint; ps RSS elsewhere). At the full view, and the most at
//             any of the zoom levels below. "empty" is the same page before opening.
//   zoom      real mouse and keyboard input: drags halving the view from 20 minutes to 1 second, a double-click reset,
//             then ctrl-scroll steps. first: the event to the first redraw on screen; full: to the redraw with every
//             point the view needs. The JSON's graphs are all in memory, so theirs are the same.
//   exact     (disk) at 1 second, the points handed to the canvas against the graphs as made: wrong counts any
//             missing, added or changed. stored: whole graphs read back and compared with #861's JSON, byte for byte.
// The page is taken offline before anything is opened. Synthetic data; requests to other origins are blocked.
// Headless only, on software rendering, so drawing is slower than on a laptop's GPU. The load average is printed too:
// other work on the machine makes timings (not memory or sizes) swing.
import { execFileSync, execSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { cpus, loadavg, tmpdir } from 'node:os';
import { join } from 'node:path';

const VIEWPORT = { width: 1440, height: 900 };
const FULL_SPAN_MS = 20 * 60_000;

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
const option = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const origin = new URL(args.find((arg) => arg.startsWith('http')) ?? 'http://localhost:4223').origin;
const counts = option('graphs', '1,3,5,10').split(',').map(Number);
const stores = option('stores', 'disk,json').split(',');
const repeat = Number(option('repeat', 3));
const keptProfile = option('profile');
const profile = keptProfile ?? mkdtempSync(join(tmpdir(), 'graph-storage-bench-'));
const log = (message) => console.error(message);

const { chromium } = await loadPlaywright();

/** Runs `work` on a page of a browser of its own, on the profile with the saved graphs, with nothing but the client to reach. */
async function withPage(path, work) {
  const context = await chromium.launchPersistentContext(profile, {
    headless: true,
    viewport: VIEWPORT,
    args: ['--use-mock-keychain']
  });
  try {
    await context.route(
      (url) => url.origin !== origin,
      (route) => route.abort()
    );
    await context.routeWebSocket(/\/socket\.io\//, (ws) => ws.close());
    const page = context.pages()[0] ?? (await context.newPage());
    page.on('pageerror', (error) => log(`page error: ${error.message}`));
    await page.goto(origin + path);
    return await work(page, context);
  } finally {
    await context.close();
  }
}

/** The bench page for this many graphs, ready, and offline before any is opened. */
const withBench = (store, graphs, work) =>
  withPage(`/graph-storage-bench?store=${store}&graphs=${graphs}`, async (page, context) => {
    await page.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 120_000 });
    await context.setOffline(true);
    return work(page, context);
  });

const bench = (page, method, ...values) =>
  page.evaluate(([method, values]) => window.graphStorageBench[method](...values), [method, values]);
const settled = (page) =>
  page.waitForFunction(() => window.graphStorageBench.settled(), null, { timeout: 180_000, polling: 20 });

const mb = (bytes) => Math.round(bytes / 1e5) / 10;
const round = (ms) => Math.round(ms);
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)];

/** This profile's browser processes, by kind. */
function processes() {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,command='], { encoding: 'utf8', maxBuffer: 64e6 })
    .split('\n')
    .map((row) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(row))
    .filter(Boolean)
    .map(([, pid, ppid, rss, command]) => ({ pid, ppid, rss: Number(rss) * 1024, command }));
  const main = rows.find(({ command }) => command.includes(`--user-data-dir=${profile}`) && !command.includes('--type='));
  return rows.filter(({ pid, ppid }) => pid === main.pid || ppid === main.pid);
}

function footprint({ pid, rss }) {
  if (process.platform !== 'darwin') return rss;
  try {
    const [, size, unit] = /Footprint: ([\d.]+) (KB|MB|GB)/.exec(execFileSync('footprint', [pid], { encoding: 'utf8' }));
    return Number(size) * { KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 }[unit];
  } catch {
    return rss;
  }
}

/** What stays in memory: after collecting garbage twice, and a moment for freed pages to go back. */
async function memory(page, context) {
  const cdp = await context.newCDPSession(page);
  for (let i = 0; i < 2; i++) await cdp.send('HeapProfiler.collectGarbage');
  await page.waitForTimeout(300);
  const { usedSize, backingStorageSize } = await cdp.send('Runtime.getHeapUsage');
  await cdp.detach();
  const all = processes();
  const tab = all.filter(({ command }) => command.includes('--type=renderer'));
  const sum = (list) => list.reduce((total, process) => total + footprint(process), 0);
  return { heapMB: mb(usedSize + backingStorageSize), tabMB: mb(sum(tab)), browserMB: mb(sum(all)) };
}

const most = (list) =>
  Object.fromEntries(Object.keys(list[0]).map((key) => [key, Math.max(...list.map((values) => values[key]))]));
const less = (a, b) => Object.fromEntries(Object.keys(a).map((key) => [key, Math.round((a[key] - b[key]) * 10) / 10]));

async function open(page) {
  await page.getByRole('button', { name: /^Open \d+ from/ }).click();
  await settled(page);
  return (await bench(page, 'delays'))[0];
}

/** The live canvas's plot, inside its axes, on the page. */
async function plot(page) {
  const box = await page.locator('graph canvas:not([data-layer])').boundingBox();
  return { left: box.x + 60, right: box.x + box.width - 40, y: box.y + box.height / 2 };
}

/** Drags across the middle half of the plot, which zooms to it. */
async function dragZoom(page) {
  const { left, right, y } = await plot(page);
  await page.mouse.move(left + (right - left) * 0.25, y);
  await page.mouse.down();
  await page.mouse.move(left + (right - left) * 0.75, y, { steps: 4 });
  await page.mouse.up();
  await settled(page);
}

/** Drag-zooms from the full view to the closest, one halving at a time, with `after` run at each stop. */
async function zoomAllTheWayIn(page, after = async () => {}) {
  for (let span = FULL_SPAN_MS; span > 1_500; span /= 2) {
    await dragZoom(page);
    await after();
  }
}

async function resetZoom(page) {
  const { left, right, y } = await plot(page);
  await page.mouse.dblclick((left + right) / 2, y);
  await settled(page);
}

async function scrollZoom(page, steps) {
  const { left, right, y } = await plot(page);
  await page.mouse.move(left + (right - left) * 0.4, y);
  await page.keyboard.down('Control');
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, -100);
    await settled(page);
  }
  await page.keyboard.up('Control');
}

const summary = (delays, key) => ({
  medianMs: round(median(delays.map((delay) => delay[key]))),
  worstMs: round(Math.max(...delays.map((delay) => delay[key])))
});

async function measure(store, graphs) {
  const opens = [];
  for (let i = 1; i < repeat; i++) {
    opens.push(await withBench(store, graphs, async (page) => (await open(page)).completeMs));
  }
  return withBench(store, graphs, async (page, context) => {
    const empty = await memory(page, context);
    opens.push((await open(page)).completeMs);
    const atRest = await memory(page, context);
    const pointsMB = mb(await bench(page, 'heldBytes'));

    await zoomAllTheWayIn(page);
    await resetZoom(page);
    await scrollZoom(page, 8);
    await resetZoom(page);
    const delays = (await bench(page, 'delays')).filter(({ completeMs }) => completeMs !== undefined);

    // Again, for memory: collecting garbage between gestures would have slowed them
    const stops = [];
    const heldAt = [];
    await zoomAllTheWayIn(page, async () => {
      stops.push(await memory(page, context));
      heldAt.push(mb(await bench(page, 'heldBytes')));
    });

    let exact;
    if (store === 'disk') {
      await bench(page, 'watchNextDraw');
      const { left, right, y } = await plot(page);
      // A shift-drag pan, so that the closest view is drawn once more
      await page.keyboard.down('Shift');
      await page.mouse.move(left + (right - left) * 0.6, y);
      await page.mouse.down();
      await page.mouse.move(left + (right - left) * 0.55, y, { steps: 4 });
      await page.mouse.up();
      await page.keyboard.up('Shift');
      await page.waitForTimeout(1_000);
      exact = await bench(page, 'checkDrawn');
    }
    return {
      openMs: { median: round(median(opens)), all: opens.map(round) },
      memory: { empty, fullView: less(atRest, empty), mostAtAnyZoom: less(most([atRest, ...stops]), empty) },
      pointsHeldMB: { fullView: pointsMB, mostAtAnyZoom: Math.max(pointsMB, ...heldAt) },
      zoom: { gestures: delays.length, first: summary(delays, 'firstMs'), full: summary(delays, 'completeMs') },
      ...(exact ? { exact } : {}),
      loadAverage: Math.round(loadavg()[0])
    };
  });
}

const output = { origin, cpus: cpus().length, stored: undefined, results: {} };
try {
  const seededBefore = keptProfile && existsSync(join(profile, 'Default', 'IndexedDB'));
  if (!seededBefore) {
    log(`saving ${Math.max(...counts)} graphs`);
    const n = Math.max(...counts);
    const { jsonBytes, jsonUsage, diskUsage, saveMs } = await withBench('disk', 0, (page) => bench(page, 'seed', n));
    output.stored = {
      graphs: n,
      jsonMBPerGraph: mb(jsonBytes / n),
      jsonOnDiskMBPerGraph: mb(jsonUsage / n),
      diskMBPerGraph: mb(diskUsage / n),
      saveMs: { median: round(median(saveMs)), worst: round(Math.max(...saveMs)) }
    };
    log(JSON.stringify(output.stored));
  }
  for (const graphs of counts) {
    for (const store of stores) {
      log(`${graphs} from ${store}`);
      const result = await measure(store, graphs);
      (output.results[graphs] ??= {})[store] = result;
      log(JSON.stringify(result));
    }
  }
  if (stores.includes('disk')) {
    log('reading whole graphs back');
    output.storedExactly = await withBench('disk', 1, async (page) => {
      const same = [];
      for (const n of [1, Math.max(...counts)]) same.push(await bench(page, 'checkStored', n));
      return same.every(Boolean);
    });
  }
} finally {
  if (!keptProfile) rmSync(profile, { recursive: true, force: true });
}
console.log(JSON.stringify(output, null, 2));
