// defer-options.js <work folder> [sizes|requests|timing|failures]...: what @defer costs and saves for the Save dialog's
// options (spike #1086). Builds copies of this client in <work folder> (kept, so a rerun skips building; delete it after
// changing the source), serves each with serve.js on port 4233 (PORT to change it) and drives them with headless
// Chromium. Runs every part unless some are named, and prints Markdown.
//   NODE_PATH=$(npm root -g) node bench/defer-options.js /tmp/defer-bench
// Builds:
//   develop      before the spike, for the total cost
//   @if          the dialog with its @defer blocks taken out, so every option is in the graph page's chunk
//   @defer       as committed
//   no prefetch  @defer, without the blocks that fetch the switched-on options once the page is idle
'use strict';
const { chromium } = require('playwright'); // global, as for the demos
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { serve } = require('./serve');

const CLIENT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT ?? 4233);
const PAGE = `http://localhost:${PORT}/graph?topics=BMS/Pack/Voltage,VCU/CarState/speed`;
const OPTIONS = ['save-link', 'save-file', 'save-image', 'save-server'];
const NAMES = { 'save-link': 'Link', 'save-file': 'File', 'save-image': 'Image', 'save-server': 'Server' };
const DIALOG = 'src/pages/graph-page/save-graph/save-graph-dialog/save-graph-dialog.component.html';
const BUTTON = 'src/pages/graph-page/save-graph/save-graph-button/save-graph-button.component.html';
/** Chrome DevTools' presets. The phone ones also slow the processor, as DevTools does for a mid-range phone. */
const NETWORKS = {
  'full speed': { reps: 10 },
  'phone, Slow 4G': { reps: 10, cpu: 4, latency: 562.5, downloadThroughput: 180000, uploadThroughput: 84375 },
  'phone, 3G': { reps: 6, cpu: 4, latency: 2000, downloadThroughput: 50000, uploadThroughput: 50000 }
};

const [workArg, ...parts] = process.argv.slice(2);
if (!workArg) throw new Error('usage: defer-options.js <work folder> [sizes|requests|timing|failures]...');
const work = path.resolve(workArg);
const wants = (part) => parts.length === 0 || parts.includes(part);

// ---- Builds

/** Where the block opened by the { at `open` ends (after its }). Every brace in these templates is matched. */
function blockEnd(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return i + 1;
  }
  throw new Error('unbalanced braces');
}

/** The template with each @defer block replaced by its main content, or by nothing when it only prefetches. */
function withoutDefer(template) {
  let out = template;
  for (let at = out.indexOf('@defer'); at >= 0; at = out.indexOf('@defer')) {
    const open = out.indexOf('{', at);
    let end = blockEnd(out, open);
    const content = out.slice(at, open).includes('when false') ? '' : out.slice(open + 1, end - 1);
    for (let next; (next = /^\s*@(?:loading|error|placeholder)[^{]*/.exec(out.slice(end))); ) end = blockEnd(out, end + next[0].length);
    out = out.slice(0, at) + content + out.slice(end);
  }
  return out;
}

const BUILDS = {
  develop: null,
  '@if': { [DIALOG]: withoutDefer, [BUTTON]: withoutDefer },
  '@defer': {},
  'no prefetch': { [BUTTON]: withoutDefer }
};

const folder = (build) => path.join(work, build.replace(/\W+/g, '-').replace(/^-/, ''));
const root = (build) => path.join(folder(build), 'dist/angular-client/browser');

function build(name) {
  const at = folder(name);
  if (fs.existsSync(path.join(root(name), 'index.html'))) return;
  fs.mkdirSync(at, { recursive: true });
  if (BUILDS[name] === null) {
    const base = execFileSync('git', ['merge-base', 'origin/develop', 'HEAD'], { cwd: CLIENT, encoding: 'utf8' }).trim();
    execFileSync('sh', ['-c', `git archive ${base} . | tar -x -C "$1"`, 'sh', at], { cwd: CLIENT });
  } else {
    fs.cpSync(CLIENT, at, { recursive: true, filter: (from) => !/\/(node_modules|dist|\.angular)$/.test(from) });
    for (const [file, change] of Object.entries(BUILDS[name])) {
      fs.writeFileSync(path.join(at, file), change(fs.readFileSync(path.join(at, file), 'utf8')));
    }
  }
  fs.symlinkSync(path.join(CLIENT, 'node_modules'), path.join(at, 'node_modules'));
  console.error(`building ${name}...`);
  execFileSync('npx', ['ng', 'build', '--configuration', 'production', '--stats-json'], { cwd: at, stdio: ['ignore', 'ignore', 'inherit'] });
}

/** Raw and gzipped bytes of a build's files, by name. */
const bytes = (name, files) =>
  files.reduce(
    (sum, file) => {
      const content = fs.readFileSync(path.join(root(name), file));
      return { files: sum.files + 1, raw: sum.raw + content.length, gzip: sum.gzip + zlib.gzipSync(content).length };
    },
    { files: 0, raw: 0, gzip: 0 }
  );
const kb = (n) => (n / 1000).toFixed(1);
const size = ({ files, raw, gzip }) => `${kb(raw)} kB (${kb(gzip)} gzipped, ${files} file${files === 1 ? '' : 's'})`;

/** The files index.html loads, those the graph page adds, and those each option adds to both. */
function chunks(name) {
  const html = fs.readFileSync(path.join(root(name), 'index.html'), 'utf8');
  const initial = [...new Set(html.match(/(?:chunk|main|polyfills|styles)-[\w-]+\.(?:js|css)/g))];
  const { outputs } = JSON.parse(fs.readFileSync(path.join(root(name), '../browser-stats.json'), 'utf8'));
  const entry = (end) => Object.keys(outputs).find((file) => outputs[file].entryPoint?.endsWith(end));
  const statics = (file, seen = new Set()) => {
    if (seen.has(file)) return seen;
    seen.add(file);
    for (const { path: next, kind } of outputs[file].imports) if (kind === 'import-statement') statics(next, seen);
    return seen;
  };
  const page = [...statics(entry('graph-page.component.ts'))].filter((file) => !initial.includes(file));
  const options = {};
  for (const option of OPTIONS) {
    const own = entry(`${option}.component.ts`);
    if (own) options[option] = [...statics(own)].filter((file) => !initial.includes(file) && !page.includes(file));
  }
  return { initial, page, options };
}

function sizes() {
  console.log('\n## Sizes (production build; nginx serves them uncompressed)\n');
  console.log('| Build | Initial bundle | Graph page, on top | Every option, on top | All of it |\n| --- | --- | --- | --- | --- |');
  for (const name of ['develop', '@if', '@defer']) {
    const { initial, page, options } = chunks(name);
    const optional = [...new Set(Object.values(options).flat())];
    const cells = [initial, page, optional, [...initial, ...page, ...optional]].map((files) => size(bytes(name, files)));
    console.log(`| ${name} | ${cells.join(' | ')} |`);
  }
  console.log('\n| Option | Its own files with @defer |\n| --- | --- |');
  for (const [option, files] of Object.entries(chunks('@defer').options)) {
    console.log(`| ${NAMES[option]} | ${size(bytes('@defer', files))} |`);
  }
}

// ---- Driving the page

let browser;
const served = { root: '' };

/** A fresh browser profile on a build. */
async function open(name, { phone = false } = {}) {
  served.root = root(name);
  served.gone = served.gone ?? new Set();
  served.gone.clear();
  const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 } });
  const page = await context.newPage();
  const requested = [];
  page.on('request', (request) => {
    const file = new URL(request.url()).pathname.slice(1);
    if (/\.js$/.test(file) && !file.startsWith('assets/')) requested.push(file);
  });
  await page.goto(`http://localhost:${PORT}/assets/env.js`); // same storage, no app
  return { context, page, requested };
}

/** Loads the graph page with these options off, a minute of data on the graph, and lets it go idle. */
async function load(page, off = []) {
  await page.evaluate((off) => localStorage.setItem('argos.flagsOff', JSON.stringify(off)), off);
  await page.goto(PAGE);
  await page.getByRole('combobox').first().click();
  await page.getByRole('option', { name: '1 minute', exact: true }).click();
  await page.locator('save-graph-button').waitFor({ state: 'attached' });
  await page.waitForFunction(() => ![...document.querySelectorAll('graph button')].find((b) => b.textContent.includes('Save CSV')).disabled);
  await idle(page);
}

async function idle(page) {
  await page.evaluate(() => new Promise((resolve) => requestIdleCallback(() => setTimeout(resolve, 200))));
  await page.waitForLoadState('networkidle');
}

const openDialog = async (page) => {
  await page.getByRole('button', { name: 'Save / Open' }).click();
  await page.locator('save-graph-dialog').waitFor();
};
const openSwitches = (page) => page.getByRole('button', { name: 'Choose Options' }).click();
const toggle = (page, option) => page.getByRole('switch', { name: NAMES[option] }).click();

async function throttle(page, { cpu = 1, latency = 0, downloadThroughput = -1, uploadThroughput = -1 }) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency, downloadThroughput, uploadThroughput });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
}

/** Milliseconds from the click `act` makes to the first frame with every one of these options usable: a control enabled in each. */
async function timeToUsable(page, options, act) {
  await page.evaluate((options) => {
    window.__usable = new Promise((resolve) => {
      let clicked;
      const usable = () => options.every((o) => document.querySelector(`${o} button:not(:disabled), ${o} input:not(.hidden):not(:disabled)`));
      const check = () => {
        if (clicked === undefined || !usable()) return;
        observer.disconnect();
        requestAnimationFrame(() => setTimeout(() => resolve(performance.now() - clicked)));
      };
      const observer = new MutationObserver(check);
      observer.observe(document.body, { childList: true, subtree: true, attributes: true });
      addEventListener('click', (event) => ((clicked = event.timeStamp), check()), { capture: true, once: true });
    });
  }, options);
  await act();
  return page.evaluate(() => window.__usable);
}

/** The options whose component was constructed, from V8's call count of each one's factory. */
function constructed(coverage) {
  return OPTIONS.filter((option) =>
    coverage.some(({ source = '', functions }) => {
      const component = source.search(new RegExp(`selectors:\\[\\[["'\`]${option}["'\`]\\]\\]`));
      if (component < 0) return false;
      const factory = source.lastIndexOf('ɵfac=function', component) + 'ɵfac='.length;
      return functions.some(({ ranges: [{ startOffset, count }] }) => startOffset === factory && count > 0);
    })
  );
}

async function requests() {
  console.log('\n## What the browser requests and builds\n');
  console.log('| Off | Build | JS requested by the time the dialog is open | Option code in it | Components constructed |\n| --- | --- | --- | --- | --- |');
  for (let off = 0; off <= OPTIONS.length; off++) {
    for (const name of ['@if', '@defer']) {
      const { context, page, requested } = await open(name);
      await page.coverage.startJSCoverage({ resetOnNavigation: false });
      await load(page, OPTIONS.slice(0, off));
      const atIdle = new Set(requested).size;
      await openDialog(page);
      await idle(page);
      const late = new Set(requested).size - atIdle;
      const built = constructed(await page.coverage.stopJSCoverage()).map((option) => NAMES[option]);
      const all = [...new Set(requested)];
      const { options } = chunks(name);
      const own = Object.entries(options).flatMap(([o, files]) => (files.every((f) => all.includes(f)) ? [NAMES[o]] : []));
      const partial = Object.values(options).flat().filter((file) => all.includes(file));
      const code = name === '@if' ? 'all, in the graph page' : own.length ? `${own.join(', ')}: ${size(bytes(name, [...new Set(partial)]))}` : 'none';
      console.log(`| ${off} | ${name} | ${size(bytes(name, all))}${late ? `, ${late} of them with the dialog` : ''} | ${code} | ${built.join(', ') || 'none'} |`);
      await context.close();
    }
  }
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.ceil((sorted.length - 1) / 2)]) / 2;
};
const spread = (values) => `${Math.round(median(values))} (${Math.round(Math.min(...values))} to ${Math.round(Math.max(...values))})`;
const group = (groups, key, value) => groups.set(key, [...(groups.get(key) ?? []), value]);

/** Switching an option on: never fetched before, then in the HTTP cache from an earlier visit, then loaded already. */
async function timing() {
  const on = new Map();
  const dialog = new Map();
  for (const [network, conditions] of Object.entries(NETWORKS)) {
    for (let rep = 0; rep < conditions.reps; rep++) {
      const swap = (names) => (rep % 2 ? [...names].reverse() : names);
      const order = [...OPTIONS.slice(rep % 4), ...OPTIONS.slice(0, rep % 4)];
      for (const name of swap(['@if', '@defer'])) {
        const { context, page } = await open(name, { phone: conditions.cpu > 1 });
        for (const cache of ['cold', 'warm']) {
          await throttle(page, {});
          await load(page, OPTIONS);
          await openDialog(page);
          await throttle(page, conditions);
          for (const option of order) {
            const took = await timeToUsable(page, [option], () => toggle(page, option));
            group(on, `${network}|${name}|${cache}`, took);
            group(on, `${network}|${name}|${cache}|${option}`, took);
          }
          for (const option of order) {
            await toggle(page, option);
            group(on, `${network}|${name}|again`, await timeToUsable(page, [option], () => toggle(page, option)));
          }
        }
        await context.close();
      }
      if (rep >= 5) continue;
      for (const name of swap(['@if', '@defer', 'no prefetch'])) {
        const { context, page } = await open(name, { phone: conditions.cpu > 1 });
        await load(page);
        await throttle(page, conditions);
        const button = page.getByRole('button', { name: 'Save / Open' });
        group(dialog, `${network}|${name}`, await timeToUsable(page, OPTIONS, () => button.click()));
        await context.close();
      }
    }
  }
  console.log('\n## From switching an option on to using it: ms, median (range)\n');
  console.log('| Connection | Build | Never fetched | In the HTTP cache | Loaded already | n each |\n| --- | --- | --- | --- | --- | --- |');
  for (const [network, { reps }] of Object.entries(NETWORKS)) {
    for (const name of ['@if', '@defer']) {
      const cells = ['cold', 'warm', 'again'].map((cache) => spread(on.get(`${network}|${name}|${cache}`)));
      console.log(`| ${network} | ${name} | ${cells.join(' | ')} | ${reps * 4} (again: ${reps * 8}) |`);
    }
  }
  console.log('\n| @defer, never fetched | ' + OPTIONS.map((o) => NAMES[o]).join(' | ') + ' |\n| --- | --- | --- | --- | --- |');
  for (const network of Object.keys(NETWORKS)) {
    console.log(`| ${network} | ${OPTIONS.map((o) => spread(on.get(`${network}|@defer|cold|${o}`))).join(' | ')} |`);
  }
  console.log('\n## From Save / Open to all four options usable, all on: ms, median (range), n = 5\n');
  console.log('| Connection | @if | @defer | @defer, no prefetch |\n| --- | --- | --- | --- |');
  for (const network of Object.keys(NETWORKS)) {
    console.log(`| ${network} | ${['@if', '@defer', 'no prefetch'].map((name) => spread(dialog.get(`${network}|${name}`))).join(' | ')} |`);
  }
}

/** What an option shows: "usable", "failed" (its @error block) or "nothing". */
const state = async (page, option) => {
  await page.waitForTimeout(600);
  if (await page.locator(option).count()) return 'usable';
  return (await page.locator('save-option[role=alert]', { hasText: NAMES[option] }).count()) ? 'failed' : 'nothing';
};
const states = async (page) => {
  const all = [];
  for (const option of OPTIONS) all.push(`${NAMES[option]} ${await state(page, option)}`);
  return all.join(', ');
};
const reopen = async (page) => {
  await page.keyboard.press('Escape');
  await page.locator('save-graph-dialog').waitFor({ state: 'detached' });
  await openDialog(page);
};

async function failures() {
  console.log('\n## When an option cannot load\n');
  for (const name of ['@defer', 'no prefetch']) {
    const { context, page } = await open(name);
    await load(page);
    await context.setOffline(true);
    await openDialog(page);
    console.log(`- All on, ${name}, connection lost before the dialog opens: ${await states(page)}`);
    await context.close();
  }

  const { context, page } = await open('@defer');
  await load(page, ['save-image']);
  await openDialog(page);
  await openSwitches(page);
  await context.setOffline(true);
  await toggle(page, 'save-image');
  console.log(`- Image switched on while offline: ${await states(page)}`);
  await context.setOffline(false);
  await toggle(page, 'save-image');
  await toggle(page, 'save-image');
  console.log(`- Back online, Image switched off and on again: ${await state(page, 'save-image')}`);
  await reopen(page);
  console.log(`- Dialog closed and opened again: ${await state(page, 'save-image')}`);
  const [chunk] = chunks('@defer').options['save-image'];
  const refetched = await page.evaluate((file) => import(`/${file}`).then(() => 'loads it', () => 'fails'), chunk);
  console.log(`- The page itself importing the same file by then: ${refetched}`);
  await page.getByRole('button', { name: 'Reload Page' }).click();
  await page.getByRole('button', { name: 'Save / Open' }).waitFor();
  await idle(page);
  await openDialog(page);
  console.log(`- After Reload Page: ${await state(page, 'save-image')}`);
  await context.close();

  const deployed = await open('@defer');
  await load(deployed.page, ['save-image']);
  await openDialog(deployed.page);
  await openSwitches(deployed.page);
  served.gone.add(chunk); // as after a deploy that renamed it: nginx answers with index.html
  await toggle(deployed.page, 'save-image');
  console.log(`- Image switched on after a newer deploy replaced its file: ${await states(deployed.page)}`);
  await deployed.context.close();
}

(async () => {
  for (const name of Object.keys(BUILDS)) build(name);
  if (wants('sizes')) sizes();
  if (!['requests', 'timing', 'failures'].some(wants)) return;
  served.root = root('@defer');
  const server = await serve(served, PORT);
  browser = await chromium.launch({ args: ['--use-mock-keychain'] });
  try {
    if (wants('requests')) await requests();
    if (wants('timing')) await timing();
    if (wants('failures')) await failures();
  } finally {
    await browser.close();
    server.close();
  }
})();
