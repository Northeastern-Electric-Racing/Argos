// What the feature flag service costs (spike #1085): bundle size with and without it, and how fast a template reads a
// flag and follows a toggle, next to the same template on a plain signal. Production builds of a copy of the client.
// Needs Playwright for node (npm i -g playwright), run headless:
//   NODE_PATH=$(npm root -g) node bench/feature-flags.bench.js [port, default 4232]
'use strict';
const { chromium } = require('playwright');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { gzipSync } = require('node:zlib');

const client = path.dirname(__dirname);
const port = Number(process.argv[2] ?? 4232);
const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'flags-bench-'));
const SERVICE = 'src/services/feature-flag.service.ts';

/** "Without flags": the same API with nothing behind it, every flag always on, so the pages build unchanged. */
const STUB = `import { Injectable } from '@angular/core';
export const FEATURE_FLAGS = [] as const;
export type FeatureFlag = 'save-graph-link' | 'save-graph-file' | 'save-graph-png' | 'save-graph-server';
@Injectable({ providedIn: 'root' })
export class FeatureFlagService {
  isOn = (_flag: FeatureFlag): boolean => true;
  turnOn = (_flag: FeatureFlag): void => undefined;
  turnOff = (_flag: FeatureFlag): void => undefined;
}
`;

/** Reads a flag as the app starts, which puts the service in the initial bundle. */
const readAtStart = (main) =>
  `import { FeatureFlagService } from 'src/services/feature-flag.service';\n` +
  main.replace('}).catch(', `}).then((app) => app.injector.get(FeatureFlagService).isOn('save-graph-png')).catch(`);

/** The timing page: 1,000 rows that show a span while a flag, a plain signal or a constant is on. */
const TIMING_MAIN = `
import { ApplicationRef, Component, createComponent, inject, signal, Type } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { FeatureFlagService } from './services/feature-flag.service';

const plain = signal(true);
@Component({ selector: 'flag-row', template: \`@if (flags.isOn('save-graph-png')) { <span>on</span> }\` })
class FlagRow { flags = inject(FeatureFlagService); }
@Component({ selector: 'plain-row', template: \`@if (on()) { <span>on</span> }\` })
class PlainRow { flags = inject(FeatureFlagService); on = plain; }
@Component({ selector: 'constant-row', template: \`@if (on) { <span>on</span> }\` })
class ConstantRow { flags = inject(FeatureFlagService); on = true; }
const rows = Array.from({ length: 1000 }, (_, i) => i);
@Component({ selector: 'flag-rows', imports: [FlagRow], template: \`@for (i of rows; track i) { <flag-row /> }\` })
class FlagRows { rows = rows; }
@Component({ selector: 'plain-rows', imports: [PlainRow], template: \`@for (i of rows; track i) { <plain-row /> }\` })
class PlainRows { rows = rows; }
@Component({ selector: 'constant-rows', imports: [ConstantRow], template: \`@for (i of rows; track i) { <constant-row /> }\` })
class ConstantRows { rows = rows; }
@Component({ selector: 'app-context', template: '' })
class Root {}

bootstrapApplication(Root).then((app: ApplicationRef) => {
  const flags = app.injector.get(FeatureFlagService);
  const time = (work: () => void) => { const start = performance.now(); work(); return performance.now() - start; };
  /** Renders 1,000 rows, then switches them off: ms for each, DOM updated. */
  const round = (rows: Type<unknown>, off: () => void, on: () => void) => {
    const host = document.body.appendChild(document.createElement('div'));
    let ref!: ReturnType<typeof createComponent>;
    const render = time(() => {
      ref = createComponent(rows, { environmentInjector: app.injector, hostElement: host });
      app.attachView(ref.hostView);
      app.tick();
    });
    if (host.querySelectorAll('span').length !== 1000) throw new Error('rows not rendered');
    const toggle = time(() => { off(); app.tick(); });
    const left = host.querySelectorAll('span').length;
    on();
    app.tick();
    ref.destroy();
    host.remove();
    return { render, toggle, left };
  };
  const reads = (read: () => boolean) => { let n = 0; const ms = time(() => { for (let i = 0; i < 1e6; i++) if (read()) n++; }); if (n !== 1e6) throw new Error(); return ms; };
  (window as any).bench = {
    flag: () => round(FlagRows, () => flags.turnOff('save-graph-png'), () => flags.turnOn('save-graph-png')),
    plain: () => round(PlainRows, () => plain.set(false), () => plain.set(true)),
    constant: () => round(ConstantRows, () => undefined, () => undefined),
    /** ns a call, over a million; the flag read is the last of the known flags, with the other three off. */
    readFlag: () => { flags.turnOff('save-graph-link'); flags.turnOff('save-graph-file'); flags.turnOff('save-graph-server');
      const ns = reads(() => flags.isOn('save-graph-png'));
      flags.turnOn('save-graph-link'); flags.turnOn('save-graph-file'); flags.turnOn('save-graph-server'); return ns; },
    readPlain: () => reads(() => plain()),
    /** us a switch, over a thousand with nothing on screen reading the flag: the signal and the localStorage write. */
    switchOnly: () => time(() => { for (let i = 0; i < 500; i++) { flags.turnOff('save-graph-png'); flags.turnOn('save-graph-png'); } })
  };
});
`;

/** Builds the copy for production; returns the bytes, raw and gzipped, of the parts of it that matter. */
function build(name) {
  execFileSync('npx', ['ng', 'build', '--stats-json'], { cwd: copy, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, NG_CLI_ANALYTICS: 'false' } });
  const dist = path.join(copy, 'dist/angular-client');
  const { outputs } = JSON.parse(fs.readFileSync(path.join(dist, 'browser-stats.json'), 'utf8'));
  /** An output and everything it imports statically. */
  const withImports = (file, seen = new Set()) => {
    if (seen.has(file) || !outputs[file]) return seen;
    seen.add(file);
    for (const { path: to, kind } of outputs[file].imports) if (kind === 'import-statement') withImports(to, seen);
    return seen;
  };
  const entry = (source) => Object.keys(outputs).find((file) => outputs[file].entryPoint?.endsWith(source));
  const size = (files) => {
    const contents = [...files].filter((file) => file.endsWith('.js')).map((file) => fs.readFileSync(path.join(dist, 'browser', file)));
    const sum = (of) => contents.reduce((total, content) => total + of(content), 0);
    return { raw: sum((c) => c.length), gzip: sum((c) => gzipSync(c).length) };
  };
  const initial = withImports(entry('src/main.ts'));
  const graph = entry('graph-page.component.ts');
  const service = Object.values(outputs).flatMap((o) => Object.entries(o.inputs)).filter(([file]) => file.endsWith(SERVICE));
  console.error(`built ${name}`);
  return {
    initial: size(initial),
    graph: graph && size([...withImports(graph)].filter((file) => !initial.has(file))),
    service: service.reduce((total, [, { bytesInOutput }]) => total + bytesInOutput, 0)
  };
}

const median = (values) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
const spread = (values) => {
  const sorted = values.toSorted((a, b) => a - b);
  const at = (q) => sorted[Math.floor(q * (sorted.length - 1))].toFixed(2);
  return `${median(values).toFixed(2)} (${at(0.1)} to ${at(0.9)})`;
};

async function timings() {
  const root = path.join(copy, 'dist/angular-client/browser');
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
  const server = http.createServer((req, res) => {
    const file = path.join(root, req.url === '/' ? 'index.html' : new URL(req.url, 'http://x').pathname);
    if (!file.startsWith(root) || !fs.existsSync(file)) return res.writeHead(404).end();
    // Cross-origin isolated, for performance.now() in 5 us steps rather than 100
    res.writeHead(200, {
      'content-type': types[path.extname(file)] ?? 'application/octet-stream',
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-embedder-policy': 'require-corp'
    });
    return res.end(fs.readFileSync(file));
  });
  await new Promise((resolve) => server.listen(port, resolve));
  const browser = await chromium.launch({ args: ['--use-mock-keychain'] });
  try {
    const page = await browser.newPage();
    page.on('pageerror', (error) => console.error(error));
    page.on('console', (message) => message.type() === 'error' && console.error(message.text()));
    await page.goto(`http://localhost:${port}/`);
    await page.waitForFunction(() => window.bench);
    // Alternating, each round starting with the next one, so drift in the machine's load falls on all alike
    const results = await page.evaluate(async () => {
      const names = Object.keys(window.bench);
      const results = Object.fromEntries(names.map((name) => [name, []]));
      for (let round = 0; round < 70; round++) {
        for (let i = 0; i < names.length; i++) {
          const name = names[(round + i) % names.length];
          const result = window.bench[name]();
          if (round >= 10) results[name].push(result); // the first ten warm up
        }
        await new Promise((resolve) => setTimeout(resolve));
      }
      return results;
    });
    return results;
  } finally {
    await browser.close();
    server.close();
  }
}

(async () => {
  const edit = (file, content) => fs.writeFileSync(path.join(copy, file), content);
  try {
    fs.cpSync(client, copy, { recursive: true, filter: (from) => !/\/(node_modules|dist|\.angular)$/.test(from) });
    fs.symlinkSync(path.join(client, 'node_modules'), path.join(copy, 'node_modules'));
    const service = fs.readFileSync(path.join(copy, SERVICE), 'utf8');
    const main = fs.readFileSync(path.join(copy, 'src/main.ts'), 'utf8');

    const withFlags = build('with flags');
    edit(SERVICE, STUB);
    const without = build('without flags');
    edit(SERVICE, service);
    edit('src/main.ts', readAtStart(main));
    const withAtStart = build('with flags, read at start');

    const delta = (a, b) => `${a.raw - b.raw} B raw, ${a.gzip - b.gzip} B gzipped`;
    const total = ({ raw, gzip }) => `${(raw / 1000).toFixed(1)} kB raw, ${(gzip / 1000).toFixed(1)} kB gzipped`;
    console.log(`Bundle, production build
  initial JS without flags       ${total(without.initial)}
  flags add to initial           ${delta(withFlags.initial, without.initial)}
  graph page JS without flags    ${total(without.graph)}
  flags add to the graph page    ${delta(withFlags.graph, without.graph)}
  flags add to initial, if something there reads one: ${delta(withAtStart.initial, without.initial)}
  the service alone, minified    ${withFlags.service} B`);

    edit('src/main.ts', TIMING_MAIN);
    build('timing page');
    const { flag, plain, constant, readFlag, readPlain, switchOnly } = await timings();
    const pick = (rounds, key) => rounds.map((round) => round[key]);
    console.log(`Timings, median (10th to 90th percentile) of ${flag.length} alternating rounds; rough, other work was running
  render 1,000 rows reading a flag, ms          ${spread(pick(flag, 'render'))}
    the same on a plain signal                  ${spread(pick(plain, 'render'))}
    the same on a constant                      ${spread(pick(constant, 'render'))}
  switch it off and update 1,000 rows, ms       ${spread(pick(flag, 'toggle'))}
    the same on a plain signal                  ${spread(pick(plain, 'toggle'))}
  one isOn call, ns                             ${spread(readFlag)}
    one plain signal read, ns                   ${spread(readPlain)}
  one switch, nothing on screen reading it, us  ${spread(switchOnly)}
  rows left after switching off: ${flag.at(-1).left} on the flag, ${plain.at(-1).left} on the signal`);
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
})();
