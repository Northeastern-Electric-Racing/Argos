// #1140's benchmark: 1, 3, 5 and 10 saved graphs of 1.2M points each (saved-graph-data.mjs) open at once, sent by
// scylla-server as views thinned to the plot, against the same graphs from #861's scylla-server, sent whole as JSON and
// then held and thinned in the browser as #1099 does. It drives the dev-only /saved-graphs-bench page, which is the real
// graph, with real mouse input in headless Chromium.
//
//   node bench/saved-graphs-bench.mjs seed  --api <url> [--json <url>] [--graphs 10]
//     Saves the graphs on this branch's scylla-server (--api) and #861's (--json), printing how long each took.
//   node bench/saved-graphs-bench.mjs run <client url> --api <url> [--json <url>] [--graphs 1,3,5,10] [--rounds 3]
//       [--link 20,40] [--db <postgres url>] [--json-db <postgres url>]
//     Times opening the graphs, zooming, panning and resetting, and measures memory and bytes received. --link adds
//     that many ms of latency and caps the link at that many Mbit/s, as over a pit laptop's Wi-Fi; --db and --json-db
//     are the two argos databases, to measure what is stored (needs psql). Prints one JSON object.
//   node bench/saved-graphs-bench.mjs check <client url> --api <url> [--graphs 2]
//     Checks what comes back against what was saved, point for point: through the server's views, its export, and by
//     dragging all the way in on the page.
//
// Times are from the input event (the click, the mouse button's release, or a pan's last move) to the first frame painted with all the
// detail the plot can show ("sharp"), and to the first frame at the new zoom at all ("first"), rounded up by as much as
// a frame. Memory is the page's JS heap and typed arrays after a garbage collection, less the same page's before opening.
import { execFileSync, execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { buildGraph, GRAPH_MS, LINE_POINTS, toFile } from './saved-graph-data.mjs';

const [command, ...args] = process.argv.slice(2);
const option = (name) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);
const api = option('api') ?? 'http://localhost:8000';
const jsonApi = option('json');
const client = args[0]?.startsWith('http') ? args[0] : 'http://localhost:4200';
const LINES = 10;
const VIEWPORT = { width: 1440, height: 900 };

/** Playwright isn't a dependency of the client; use a global install when the client doesn't have it. */
async function loadPlaywright() {
  try {
    return await import('playwright');
  } catch {
    const root = execSync('npm root -g', { encoding: 'utf8' }).trim();
    return createRequire(`${root}/`)('playwright');
  }
}

const round = (value, places = 1) => Number(value.toFixed(places));
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const summary = (values) => ({ median: Math.round(median(values)), max: Math.round(Math.max(...values)) });
const log = (...message) => console.error(...message);

async function seed() {
  for (let n = 1; n <= Number(option('graphs') ?? 10); n++) {
    const file = toFile(buildGraph(n));
    for (const url of [api, jsonApi].filter(Boolean)) {
      const start = performance.now();
      const response = await fetch(`${url}/graphs/add`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: file
      });
      if (!response.ok) throw new Error(`${url}: ${await response.text()}`);
      log(
        `graph ${n}, ${round(file.length / 1e6)} MB of JSON, saved on ${url} in ${Math.round(performance.now() - start)} ms`
      );
    }
  }
}

/** The benchmark page with `graphs` ready to open, and how to work it. */
async function openPage(browser, graphs, json) {
  const context = await browser.newContext({ viewport: VIEWPORT });
  await context.route('**/env.js', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: `window.__env = { BACKEND_URL: '${api}' };` })
  );
  // The app shell's live data would share the link and the main thread
  await context.route(/\/socket\.io\//, (route) => route.abort());
  await context.routeWebSocket(/\/socket\.io\//, (ws) => ws.close());
  const page = await context.newPage();
  page.on('pageerror', (error) => log(`page error: ${error.message}`));
  await page.addInitScript(() => {
    window.__inputs = {};
    for (const type of ['click', 'mousemove', 'mouseup', 'dblclick']) {
      addEventListener(type, (event) => (window.__inputs[type] = event.timeStamp), { capture: true });
    }
    window.__longTasks = [];
    new PerformanceObserver((list) => {
      for (const { startTime, duration } of list.getEntries()) window.__longTasks.push({ startTime, duration });
    }).observe({ type: 'longtask' });
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  let received = 0;
  cdp.on('Network.loadingFinished', ({ encodedDataLength }) => (received += encodedDataLength));

  await page.goto(`${client}/saved-graphs-bench?graphs=${graphs}${json ? `&json=${encodeURIComponent(jsonApi)}` : ''}`);
  const button = page.getByRole('button', { name: `Open ${graphs} Graphs` });
  await button.waitFor();
  await page.waitForTimeout(1500);
  const link = option('link')?.split(',').map(Number);
  if (link) {
    const [latency, mbits] = link;
    const throughput = (mbits * 1e6) / 8;
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency,
      downloadThroughput: throughput,
      uploadThroughput: throughput
    });
  }

  /** The page's heap and typed arrays in MB, after a garbage collection. */
  async function memory() {
    for (let i = 0; i < 3; i++) await cdp.send('HeapProfiler.collectGarbage');
    const { usedSize, backingStorageSize = 0 } = await cdp.send('Runtime.getHeapUsage');
    return (usedSize + backingStorageSize) / 1e6;
  }

  /** Works the page with `act`, and times the redraws since the `input` event it ends with. */
  async function timed(input, act) {
    const before = await page.evaluate(() => window.savedGraphsBench.draws.length);
    received = 0;
    await act();
    await page.waitForFunction(
      ([from, lines]) => {
        const draws = window.savedGraphsBench.draws.slice(from);
        const last = draws.at(-1);
        return last?.sharp && last.paintedAt && last.lines === lines && performance.now() - last.paintedAt > 400;
      },
      [before, graphs * LINES],
      { timeout: 300_000, polling: 100 }
    );
    return page
      .evaluate(
        ([from, type]) => {
          const at = window.__inputs[type];
          const draws = window.savedGraphsBench.draws.slice(from).filter(({ drawnAt }) => drawnAt >= at);
          const sharp = draws.find((draw) => draw.sharp);
          const tasks = window.__longTasks.filter((task) => task.startTime + task.duration >= at);
          return {
            first: draws[0].paintedAt - at,
            sharp: sharp.paintedAt - at,
            longestTask: Math.max(0, ...tasks.map(({ duration }) => duration))
          };
        },
        [before, input]
      )
      .then((times) => ({ ...times, received }));
  }

  const plot = async () => {
    const box = await page.locator('graph canvas:not([data-layer])').boundingBox();
    // Clear of the y-axis' labels and the right edge's padding
    return { left: box.x + 70, width: box.width - 110, y: box.y + box.height / 2 };
  };
  /** Drags across the plot, from one fraction of its width to another. */
  async function drag(from, to, steps = 8) {
    const { left, width, y } = await plot();
    await page.mouse.move(left + from * width, y);
    await page.mouse.down();
    await page.mouse.move(left + to * width, y, { steps });
    await page.mouse.up();
  }

  return {
    page,
    memory,
    open: () => timed('click', () => button.click()),
    zoom: (from, to) => timed('mouseup', () => drag(from, to)),
    // A pan redraws as the mouse moves, so its last move is what the last redraw answers
    pan: (from, to) =>
      timed('mousemove', async () => {
        await page.keyboard.down('Shift');
        await drag(from, to, 20);
        await page.keyboard.up('Shift');
      }),
    reset: () =>
      timed('dblclick', async () => {
        const { left, width, y } = await plot();
        await page.mouse.dblclick(left + width / 2, y);
      }),
    /** The saved points drawn, by graph and topic. */
    points: () => page.evaluate(() => window.savedGraphsBench.points()),
    close: () => context.close()
  };
}

async function measure(browser, graphs, json) {
  const bench = await openPage(browser, graphs, json);
  const before = await bench.memory();
  const opened = await bench.open();
  const result = {
    open: {
      ms: Math.round(opened.sharp),
      longestTaskMs: Math.round(opened.longestTask),
      receivedMB: round(opened.received / 1e6, 2)
    },
    memoryMB: { whole: round((await bench.memory()) - before) }
  };
  const steps = { 'zoom to 5 min': [], 'zoom to 1 min': [], 'pan at 1 min': [], 'zoom to 6 s': [], reset: [] };
  for (let i = 0; i < Number(option('rounds') ?? 3); i++) {
    const at = 0.2 + (i % 5) * 0.12;
    steps['zoom to 5 min'].push(await bench.zoom(at, at + 0.25));
    if (i === 0) result.memoryMB['5 min'] = round((await bench.memory()) - before);
    steps['zoom to 1 min'].push(await bench.zoom(at, at + 0.2));
    steps['pan at 1 min'].push(await bench.pan(0.6, 0.3));
    steps['zoom to 6 s'].push(await bench.zoom(at, at + 0.1));
    if (i === 0) result.memoryMB['6 s'] = round((await bench.memory()) - before);
    steps.reset.push(await bench.reset());
  }
  for (const [step, times] of Object.entries(steps)) {
    result[step] = {
      firstMs: summary(times.map(({ first }) => first)),
      sharpMs: summary(times.map(({ sharp }) => sharp)),
      receivedKB: Math.round(median(times.map(({ received }) => received)) / 1e3)
    };
  }
  await bench.close();
  return result;
}

/** What a graph takes in a database, tables and indexes, in MB. */
function storedMB(url, tables) {
  const sizes = tables.map((table) => `pg_total_relation_size('${table}')`).join(' + ');
  const sql = `VACUUM FULL ${tables.join(', ')}`;
  execFileSync('psql', [url, '-qc', sql]);
  const bytes = execFileSync('psql', [url, '-tAc', `SELECT (${sizes}) / count(*) FROM saved_graph`], { encoding: 'utf8' });
  return round(Number(bytes) / 1e6, 2);
}

async function run() {
  const { chromium } = await loadPlaywright();
  const output = {
    link: option('link') ?? 'loopback',
    pointsPerGraph: LINES * LINE_POINTS,
    storedMBPerGraph: {},
    graphs: {}
  };
  output.storedMBPerGraph.json = round(toFile(buildGraph(1)).length / 1e6, 2);
  if (option('db')) output.storedMBPerGraph.server = storedMB(option('db'), ['saved_block', 'saved_line', 'saved_graph']);
  if (option('json-db')) output.storedMBPerGraph.jsonb = storedMB(option('json-db'), ['saved_graph']);
  for (const graphs of (option('graphs') ?? '1,3,5,10').split(',').map(Number)) {
    output.graphs[graphs] = {};
    for (const mode of ['server', ...(jsonApi ? ['json'] : [])]) {
      log(`${graphs} graphs, ${mode}`);
      // A fresh browser each time, so no run inherits another's memory
      const browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain'] });
      try {
        output.graphs[graphs][mode] = await measure(browser, graphs, mode === 'json');
      } finally {
        await browser.close();
      }
    }
  }
  console.log(JSON.stringify(output, null, 2));
}

/** Whether two numbers are the same f64, bit for bit. */
const same = (a, b) => Object.is(a, b);

function assertPoints(what, times, values, expected, from, to) {
  const count = to - from;
  let ok = times.length === count && values.length === count;
  for (let i = 0; ok && i < count; i++)
    ok = same(times[i], expected.times[from + i]) && same(values[i], expected.values[from + i]);
  if (!ok) throw new Error(`${what}: ${times.length} points came back that aren't the ${count} saved`);
  return count;
}

/** The index of the first of `times` at or after `t`. */
const firstAt = (times, t) => {
  const i = times.findIndex((time) => time >= t);
  return i < 0 ? times.length : i;
};

async function check() {
  const count = Number(option('graphs') ?? 2);
  const listed = (await (await fetch(`${api}/graphs`)).json())
    .filter(({ name }) => name.startsWith('Bench '))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, count);
  const originals = new Map(listed.map(({ name }) => [name, buildGraph(Number(name.slice(6)))]));

  for (const { id, name } of listed) {
    const { graph } = await (await fetch(`${api}/graphs/export/${id}`)).json();
    let points = 0;
    for (const [i, { topic, lines }] of graph.series.entries()) {
      const times = lines[0].map(([time]) => time);
      const values = lines[0].map(([, value]) => value);
      points += assertPoints(`${name}'s export of ${topic}`, times, values, originals.get(name).series[i], 0, LINE_POINTS);
    }
    log(`${name}: all ${points} exported points are the ones saved`);
  }

  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain'] });
  try {
    const bench = await openPage(browser, listed.length, false);
    await bench.open();
    // Every whole view's point is one that was saved
    let thinned = 0;
    for (const { graph, key, points } of await bench.points()) {
      const original = originals.get(graph).series.find(({ topic }) => `${topic} 0` === key);
      const saved = new Map(Array.from(original.times, (time, i) => [time, original.values[i]]));
      if (!points.every(({ x, y }) => same(saved.get(x), y)))
        throw new Error(`${graph} ${key}: drew a point that wasn't saved`);
      const [lowest, highest] = [Math.min, Math.max].map((pick) => original.values.reduce((a, b) => pick(a, b)));
      const drawn = points.map(({ y }) => y);
      if (!drawn.includes(lowest) || !drawn.includes(highest))
        throw new Error(`${graph} ${key}: lost its lowest or highest`);
      thinned += points.length;
    }
    log(`whole view: all ${thinned} points drawn are saved ones, with every line's lowest and highest`);

    let closest = 0;
    for (const at of [0.03, 0.31, 0.5, 0.72, 0.9]) {
      // 20 min to 1 min, 3 s, then as far in as it goes (1 s)
      await bench.zoom(at, at + 0.05);
      await bench.zoom(0.5, 0.55);
      await bench.zoom(0.5, 0.52);
      for (const { graph, key, points } of await bench.points()) {
        const original = originals.get(graph).series.find(({ topic }) => `${topic} 0` === key);
        const from = firstAt(original.times, points[0].x);
        const drawn = [points.map(({ x }) => x), points.map(({ y }) => y)];
        const span = points.at(-1).x - points[0].x;
        if (span < 1000 || span > 1100) throw new Error(`${graph} ${key}: zoomed in to ${span} ms, not about a second`);
        closest += assertPoints(`${graph} ${key} zoomed in`, ...drawn, original, from, from + points.length);
      }
      await bench.reset();
    }
    log(`zoomed all the way in at 5 places: all ${closest} points drawn are the ones saved there, none left out`);
    await bench.close();
  } finally {
    await browser.close();
  }

  // Minute by minute through the server's views, as no one could drag through all of it
  for (const { name, lines } of listed) {
    let points = 0;
    for (const [i, { id, startMs }] of lines.entries()) {
      const original = originals.get(name).series[i];
      for (let from = startMs; from < startMs + GRAPH_MS; from += 60_000) {
        const query = `columns=1600&window=${from}:${from + 60_000}:${id}`;
        const seen = readLine(await (await fetch(`${api}/graphs/view?${query}`)).arrayBuffer());
        const first = Math.max(0, firstAt(original.times, from) - 1);
        const after = original.times.findIndex((time) => time > from + 60_000);
        const end = after < 0 ? LINE_POINTS : after + 1;
        points += assertPoints(`${name} ${original.topic} from ${from}`, seen.times, seen.values, original, first, end);
      }
    }
    log(`${name}: every minute's view has every point saved in it (${points}, with the ones either side)`);
  }
}

/** One line's answer to a view, unpacked with exact integers so as not to share the client's arithmetic. */
function readLine(body) {
  const view = new DataView(body);
  const count = view.getUint32(8, true);
  let at = 12;
  const column = () => {
    const decimals = view.getUint8(at++);
    if (decimals === 255) return Array.from({ length: count }, () => view.getFloat64((at += 8) - 8, true));
    let scaled = 0n;
    return Array.from({ length: count }, () => {
      let zigzag = 0n;
      for (let shift = 0n, byte = 128; byte >= 128; shift += 7n) {
        byte = view.getUint8(at++);
        zigzag |= BigInt(byte & 127) << shift;
      }
      scaled += zigzag & 1n ? -((zigzag + 1n) >> 1n) : zigzag >> 1n;
      // As the decimal it stands for, parsed
      return Number(`${scaled}e-${decimals}`);
    });
  };
  return { times: column(), values: column() };
}

const commands = { seed, run, check };
if (!commands[command]) {
  log('usage: node bench/saved-graphs-bench.mjs seed|run|check ... (see the top of this file)');
  process.exit(1);
}
await commands[command]();
