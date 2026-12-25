// The saved-graph file benchmark (#1137): the graph page with 1, 3, 5 and 10 saved graphs open, each a synthetic Run of
// 1.2M datapoints, from packed files and from the same graphs as #861's JSON. Prints one JSON object.
//
//   node bench/saved-graph-file-bench.mjs <url> [--headed] [--counts=1,3,5,10] [--repeats=3]
//
// <url> is the client's origin (http://localhost:4221, from ng serve). Needs no scylla-server: its answers are mocked.
//
// files: each format's size, and the JSON's gzipped; per topic too; and exact, whether unpacking each file gives back
// every time and value bit for bit. noisiest: the same for a Run whose every topic is a float with noise to its last bit.
// Then, for each format and count, on a fresh page (medians of the repeats, and the slowest zoom of all):
//   openMs         from the file picker's change event to the frame showing every graph's first topic
//   longestTaskMs  the longest the page was unresponsive while opening
//   memoryMB       JavaScript heap and array buffers after a garbage collection, over the page's with none open
//   zoomMs         from letting go of a mouse drag over a quarter of the plot to the frame showing it: with one topic
//                  of every graph shown, and with all ten; resetMs: from the double-click back to the whole Run
//   zoomedIn       zoomed in with the mouse until it stops, whether the points drawn for every topic of every graph are
//                  exactly the ones synthesized between the plot's edges, and how many that was
// Both formats are drawn by the same code (#1099's second chart). Headless by default, on software rendering at 1x;
// see browser.mjs for --headed, BENCH_GPU and BENCH_SW.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { launchChromium } from './browser.mjs';
import { jsonFile, mockScylla, packedFile, pointsOf, syntheticRun, unpackSavedGraph } from './saved-graph-files.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => args.find((arg) => arg.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const origin = new URL(args.find((arg) => !arg.startsWith('--')) ?? 'http://localhost:4221').origin;
const counts = option('counts', '1,3,5,10').split(',').map(Number);
const repeats = Number(option('repeats', '3'));
const ZOOMS = 5;

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const round = (value) => Math.round(value * 10) / 10;
const megabytes = (bytes) => Math.round(bytes / 1e4) / 100;

/** Whether two lists of numbers are the same, bit for bit. */
const same = (a, b) => a.length === b.length && a.every((value, i) => Object.is(value, b[i]));

async function measureFile(run, lines) {
  const packed = await packedFile(run, lines);
  const json = jsonFile(run, lines);
  const read = await unpackSavedGraph(packed);
  const exact = read.series.every(({ lines: [line] }, i) => {
    const { times, values } = pointsOf(line);
    return same(times, lines[i].times) && same(values, lines[i].values);
  });
  return { packed, json, exact };
}

/** The sizes of a Run's files, and of each of its topics' alone. */
async function sizes(run, lines) {
  const { packed, json, exact } = await measureFile(run, lines);
  const topics = {};
  for (const line of lines) topics[line.topic] = (await packedFile(run, [line])).length / line.times.length;
  return {
    exact,
    packedMB: megabytes(packed.length),
    jsonMB: megabytes(json.length),
    gzippedJsonMB: megabytes(gzipSync(json).length),
    packedBytesPerPoint: Object.fromEntries(Object.entries(topics).map(([topic, bytes]) => [topic, round(bytes)]))
  };
}

/** In the page, before it loads: notes long tasks, and when each mouse and file event leads to a new frame. */
function instrument() {
  const bench = { longTasks: [], frameAfter: {} };
  window.__bench = bench;
  new PerformanceObserver((list) => {
    for (const { startTime, duration } of list.getEntries()) bench.longTasks.push({ startTime, duration });
  }).observe({ type: 'longtask', buffered: true });
  // The first frame after an event is drawn by the first animation frame after its handlers; a message posted from
  // that runs once it has been handed over to be shown
  bench.untilFrame = (from) =>
    new Promise((resolve) => {
      requestAnimationFrame(() => {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = () => resolve(performance.now() - from);
        port2.postMessage(null);
      });
    });
  for (const type of ['mouseup', 'dblclick', 'click']) {
    window.addEventListener(type, (event) => (bench.frameAfter[type] = bench.untilFrame(event.timeStamp)), true);
  }
  window.addEventListener('change', (event) => (bench.pickedAt = event.timeStamp), true);
  /** The saved chart, through Angular's debugging API (ng serve only) and Chart.js's registry. */
  bench.savedChart = () => {
    const canvas = document.querySelector('graph canvas[data-layer="saved"]');
    const live = window.ng
      .getDirectives(document.querySelector('graph canvas:not([data-layer])'))
      .find(({ chart }) => chart);
    return canvas && live.chart.constructor.getChart(canvas);
  };
}

/** In the page: resolves once `lines` saved lines are drawn, with how long after the files were picked. */
async function untilDrawn(lines) {
  const bench = window.__bench;
  while (bench.savedChart()?.data.datasets.length !== lines) await new Promise(requestAnimationFrame);
  const openMs = await bench.untilFrame(bench.pickedAt);
  const longest = bench.longTasks.filter(({ startTime }) => startTime >= bench.pickedAt - 50);
  return { openMs, longestTaskMs: Math.max(0, ...longest.map(({ duration }) => duration)) };
}

/** In the page: each saved line's points between the plot's edges, at their own times. */
function drawnPoints() {
  const chart = window.__bench.savedChart();
  const { min, max } = chart.scales.x;
  return {
    min,
    max,
    lines: chart.data.datasets.map(({ data }) => data.filter(({ x }) => x >= min && x <= max).map(({ x, y }) => [x, y]))
  };
}

async function memory(cdp) {
  await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('HeapProfiler.collectGarbage');
  const { usedSize, backingStorageSize = 0 } = await cdp.send('Runtime.getHeapUsage');
  return usedSize + backingStorageSize;
}

async function measureOpen(browser, files, runs) {
  const context = await browser.newContext({ viewport: args.includes('--headed') ? null : { width: 1440, height: 900 } });
  try {
    await mockScylla(context, origin);
    const page = await context.newPage();
    page.on('pageerror', (error) => console.error(`page error: ${error.message}`));
    await page.addInitScript(instrument);
    await page.goto(`${origin}/graph`);
    const open = page.getByRole('button', { name: 'Open Saved' });
    await open.waitFor();
    await page.waitForTimeout(500);
    const cdp = await context.newCDPSession(page);
    const before = await memory(cdp);

    const picker = page.waitForEvent('filechooser');
    await open.click();
    await (await picker).setFiles(files);
    const opened = await page.evaluate(untilDrawn, files.length);
    const memoryMB = megabytes((await memory(cdp)) - before);

    const plot = await page.evaluate(() => {
      const { left, right, top, bottom } = window.__bench.savedChart().chartArea;
      const box = document.querySelector('graph canvas[data-layer="saved"]').getBoundingClientRect();
      return { x: box.left + left, y: box.top + (top + bottom) / 2, width: right - left };
    });
    const drag = async (from, to) => {
      await page.mouse.move(plot.x + from * plot.width, plot.y);
      await page.mouse.down();
      await page.mouse.move(plot.x + to * plot.width, plot.y, { steps: 5 });
      await page.mouse.up();
      return page.evaluate(() => window.__bench.frameAfter.mouseup);
    };
    const reset = async () => {
      await page.mouse.dblclick(plot.x + plot.width / 2, plot.y);
      return page.evaluate(() => window.__bench.frameAfter.dblclick);
    };
    const zooms = async () => {
      const [zoomMs, resetMs] = [[], []];
      for (let i = 0; i < ZOOMS; i++) {
        zoomMs.push(await drag(0.1 + 0.15 * i, 0.35 + 0.15 * i));
        // Apart, so no click pairs up with the one before
        await page.waitForTimeout(600);
        resetMs.push(await reset());
        await page.waitForTimeout(600);
      }
      return { zoomMs, resetMs };
    };
    const oneTopic = await zooms();
    await page.getByRole('button', { name: 'All Topics' }).click();
    await page.waitForFunction((lines) => window.__bench.savedChart().data.datasets.length === lines, files.length * 10);
    await page.waitForTimeout(500);
    const allTopics = await zooms();

    // In, a third at a time, until the time shown stops shrinking
    let [span, last] = [Infinity, Infinity];
    let drawn;
    do {
      last = span;
      await drag(0.4, 0.73);
      await page.waitForTimeout(300);
      drawn = await page.evaluate(drawnPoints);
      span = drawn.max - drawn.min;
    } while (span < last * 0.99);
    // Every graph is lined up with the first, which with nothing under them is at its own times
    const startOf = (lines) => Math.min(...lines.map(({ times }) => times[0]));
    const start = startOf(runs[0]);
    const expected = runs.flatMap((lines) => {
      const shift = start - startOf(lines);
      return lines.map(({ times, values }) => {
        const points = [];
        times.forEach((time, i) => {
          if (time + shift >= drawn.min && time + shift <= drawn.max) points.push([time + shift, values[i]]);
        });
        return points;
      });
    });
    const zoomedIn = {
      exact:
        drawn.lines.length === expected.length && drawn.lines.every((points, i) => same(points.flat(), expected[i].flat())),
      points: drawn.lines.flat().length,
      shownMs: Math.round(span)
    };
    return { ...opened, memoryMB, oneTopic, allTopics, zoomedIn };
  } finally {
    await context.close();
  }
}

const folder = mkdtempSync(join(tmpdir(), 'saved-graph-files-'));
const browser = await launchChromium({ headed: args.includes('--headed') });
try {
  const runs = Array.from({ length: Math.max(...counts) }, (_, i) => syntheticRun(i + 1));
  const output = { headed: args.includes('--headed'), repeats, files: {}, noisiest: {}, open: { packed: {}, json: {} } };
  output.files = await sizes(1, runs[0]);
  output.noisiest = await sizes(1, syntheticRun(1, undefined, { everyBitNoisy: true }));
  output.everyFileExact = true;
  for (const [i, lines] of runs.entries()) {
    const { packed, json, exact } = await measureFile(i + 1, lines);
    output.everyFileExact &&= exact;
    writeFileSync(join(folder, `Run ${i + 1}.argosgraph`), packed);
    writeFileSync(join(folder, `Run ${i + 1}.json`), json);
  }

  for (const count of counts) {
    const results = { packed: [], json: [] };
    // Turn about, so a busy spell on the machine slows both
    for (let repeat = 0; repeat < repeats; repeat++) {
      for (const [format, extension] of [
        ['packed', 'argosgraph'],
        ['json', 'json']
      ]) {
        console.error(`${count} from ${format}, ${repeat + 1} of ${repeats}`);
        const files = Array.from({ length: count }, (_, i) => join(folder, `Run ${i + 1}.${extension}`));
        results[format].push(await measureOpen(browser, files, runs.slice(0, count)));
      }
    }
    for (const [format, measured] of Object.entries(results)) {
      const of = (pick) => round(median(measured.flatMap(pick)));
      const zooming = (topics) => ({
        zoomMs: of((result) => result[topics].zoomMs),
        slowestZoomMs: round(Math.max(...measured.flatMap((result) => result[topics].zoomMs))),
        resetMs: of((result) => result[topics].resetMs)
      });
      output.open[format][count] = {
        openMs: of(({ openMs }) => openMs),
        longestTaskMs: of(({ longestTaskMs }) => longestTaskMs),
        memoryMB: of(({ memoryMB }) => memoryMB),
        oneTopic: zooming('oneTopic'),
        allTopics: zooming('allTopics'),
        zoomedIn: { ...measured[0].zoomedIn, exact: measured.every(({ zoomedIn }) => zoomedIn.exact) }
      };
    }
  }
  console.log(JSON.stringify(output, null, 2));
} finally {
  await browser.close();
  rmSync(folder, { recursive: true });
}
