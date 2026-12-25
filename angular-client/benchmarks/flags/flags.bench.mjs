// What the flag system costs, in code, bundle and time, against the same app with no flags and with a hand-rolled service:
//   NODE_PATH=$(npm root -g) node benchmarks/flags/flags.bench.mjs [--bundle | --time]
// Run it from angular-client/ after npm ci. It builds in a copy of the client in the OS's temp folder. The timings need
// Playwright's Chromium (npm i -g playwright && npx playwright install chromium), which runs headless.
import { execFileSync } from 'node:child_process';
import { constants, cpSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { gzipSync } from 'node:zlib';

const client = process.cwd();
const only = process.argv[2];
const work = realpathSync(mkdtempSync(join(tmpdir(), 'argos-flags-bench-')));
const dist = join(work, 'dist/angular-client/browser');
const SERVICE = 'src/services/flag.service.ts';
const HAND_ROLLED = 'benchmarks/flags/hand-rolled.ts';

const read = (path) => readFileSync(join(client, path), 'utf8');
const put = (path, text) => writeFileSync(join(work, path), text);
const kb = (bytes) => `${(bytes / 1000).toFixed(1)} kB`;
const quantile = (values, q) => [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) * q)];

/** Lines that are neither blank nor comment. */
const codeLines = (path) =>
  read(path)
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\/\*|\*|$)/.test(line)).length;

const build = () =>
  execFileSync('npx', ['ng', 'build', '--configuration', 'production', '--progress=false'], { cwd: work, stdio: 'pipe' });

/** The build's JS, raw and gzipped: what loads before any lazy route, and all of it. */
function sizes() {
  const names = readdirSync(dist).filter((name) => name.endsWith('.js'));
  const js = new Map(names.map((name) => [name, readFileSync(join(dist, name))]));
  const initial = new Set();
  const load = (name) => {
    if (!js.has(name) || initial.has(name)) return;
    initial.add(name);
    // Static imports only: a lazy route is import("./chunk")
    for (const [, next] of js
      .get(name)
      .toString()
      .matchAll(/(?:from|import)\s*"\.\/([^"]+\.js)"/g))
      load(next);
  };
  for (const [, name] of readFileSync(join(dist, 'index.html'), 'utf8').matchAll(/(?:src|href)="([^"]+\.js)"/g)) load(name);
  const total = (set, size) => [...set].reduce((sum, name) => sum + size(js.get(name)), 0);
  const both = (set) => ({
    raw: total(set, (file) => file.length),
    gzip: total(set, (file) => gzipSync(file, { level: 9 }).length)
  });
  return { initial: both(initial), all: both(names) };
}

function bundle() {
  // As built, the service loads with the graph page. "Eager" is its cost once something on every page, such as the nav
  // bar, reads a flag: main.ts then creates it.
  const main = read('src/main.ts');
  const eager =
    `import { inject, provideAppInitializer } from '@angular/core';\nimport { FlagService } from './services/flag.service';\n` +
    main.replace('providers: [', 'providers: [provideAppInitializer(() => void inject(FlagService)), ');
  const services = { 'no flags': 'benchmarks/flags/none.ts', OpenFeature: SERVICE, 'hand-rolled': HAND_ROLLED };
  for (const [mode, text] of Object.entries({
    'as built, read on the graph page': main,
    'eager, read on every page': eager
  })) {
    console.log(`\nJavaScript, ${mode}`);
    let base;
    for (const [name, path] of Object.entries(services)) {
      put(SERVICE, read(path));
      put('src/main.ts', text);
      build();
      const size = sizes();
      const part = (key) =>
        base
          ? `+${kb(size[key].raw - base[key].raw)}, +${kb(size[key].gzip - base[key].gzip)} gzipped`
          : `${kb(size[key].raw)}, ${kb(size[key].gzip)} gzipped`;
      console.log(`  ${name.padEnd(12)} initial ${part('initial')}; all ${part('all')}`);
      base ??= size;
    }
  }
}

/** Serves the build, cross-origin isolated so performance.now() ticks every 5 µs instead of 100. */
const serve = () =>
  new Promise((resolve) => {
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
    const server = createServer(({ url }, response) => {
      const path = join(dist, url === '/' ? 'index.html' : url);
      try {
        const body = readFileSync(path);
        response.writeHead(200, {
          'content-type': types[extname(path)] ?? 'application/octet-stream',
          'cross-origin-opener-policy': 'same-origin',
          'cross-origin-embedder-policy': 'require-corp'
        });
        response.end(body);
      } catch {
        response.writeHead(404).end();
      }
    }).listen(0, () => resolve(server));
  });

async function time() {
  const ROUNDS = 60;
  const WARM_UP = 10;
  put(SERVICE, read(SERVICE));
  put('src/main.ts', read('benchmarks/flags/page.ts'));
  put('src/hand-rolled.ts', read(HAND_ROLLED));
  build();
  const server = await serve();
  const { chromium } = createRequire(import.meta.url)('playwright');
  const browser = await chromium.launch({ args: ['--use-mock-keychain'] });
  try {
    const page = await browser.newPage();
    await page.goto(`http://localhost:${server.address().port}/`);
    await page.waitForFunction(() => 'bench' in window);
    const readers = await page.evaluate(() => window.readers);

    for (const count of [1, 1000]) {
      const runs = new Map(readers.map((name) => [name, []]));
      for (let round = 0; round < ROUNDS + WARM_UP; round++) {
        // A different one goes first each round, so drift on a busy machine falls on all alike
        for (const name of readers.map((_, i) => readers[(i + round) % readers.length])) {
          const run = await page.evaluate(([name, count]) => window.bench(name, count), [name, count]);
          if (round >= WARM_UP) runs.get(name).push(run);
        }
      }
      console.log(
        `\nA template with ${count} read(s) of a flag, ms: median (95th percentile) of ${ROUNDS} alternating runs`
      );
      for (const [name, all] of runs) {
        const stat = (key) => {
          const values = all.map((run) => run[key]);
          return `${key} ${quantile(values, 0.5).toFixed(3)} (${quantile(values, 0.95).toFixed(3)})`;
        };
        console.log(`  ${name.padEnd(26)} ${['render', 'check', 'toggle'].map(stat).join('  ')}`);
      }
    }

    const calls = [];
    for (let i = 0; i < 20; i++) calls.push(await page.evaluate(() => window.calls()));
    console.log('\nOne read outside a template, ns: median of 20 runs of 100,000');
    for (const name of Object.keys(calls[0])) {
      const ns = calls.map((run) => run[name]);
      console.log(`  ${name.padEnd(30)} ${quantile(ns, 0.5).toFixed(0)}`);
    }

    console.log('\nHandlers left on OpenFeature after 100 readers are created and destroyed');
    for (const name of readers) {
      const left = await page.evaluate((name) => {
        const before = window.handlers();
        window.bench(name, 100);
        return window.handlers() - before;
      }, name);
      console.log(`  ${name.padEnd(26)} ${left}`);
    }
  } finally {
    await browser.close();
    server.close();
  }
}

try {
  console.log('Lines of code, without comments or blanks');
  for (const path of [SERVICE, HAND_ROLLED]) console.log(`  ${codeLines(path)}  ${path}`);
  // COPYFILE_FICLONE copies on write where the disk can (APFS, Btrfs), so node_modules costs next to nothing
  cpSync(client, work, {
    recursive: true,
    verbatimSymlinks: true,
    mode: constants.COPYFILE_FICLONE,
    filter: (path) => !['dist', '.angular'].some((skip) => path === join(client, skip))
  });
  if (only !== '--time') bundle();
  if (only !== '--bundle') await time();
} finally {
  rmSync(work, { recursive: true, force: true });
}
