// Opens the real graph page in Chrome with synthetic data plotting live over a saved Run, to try #1143's hover by hand.
// No backend needed; the client has to be a development build (ng serve). Close the window to stop.
//
//   node bench/try-saved-gap.mjs <url>
import { createRequire } from 'node:module';
import { loadPlaywright } from './bench.utils.mjs';

const mock = createRequire(import.meta.url)('../demos/v1/scripts/graph-page-mock.js');
const { chromium } = await loadPlaywright();
const browser = await chromium.launch({ channel: 'chrome', headless: false, args: ['--use-mock-keychain'] });
const page = await (await browser.newContext({ viewport: null })).newPage();
await page.goto((process.argv[2] ?? 'http://localhost:4200') + mock.route);
// A longer saved Run than the demo's, so there is time to look around before live reaches its end
await mock.start(page, { spanMs: 5 * 60_000 });
await page.waitForEvent('close', { timeout: 0 });
await browser.close();
