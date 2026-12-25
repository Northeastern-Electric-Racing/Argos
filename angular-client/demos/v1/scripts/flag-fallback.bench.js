// Measures spike #1087, one fixed default when every option is switched off, on the real graph page in headless
// Chromium, with scylla-server answered in the browser (graph-mock.js). Serve the branch's client, then:
//   NODE_PATH=$(npm root -g) node demos/v1/scripts/flag-fallback.bench.js http://localhost:4234
// 1. Every on/off combination of the four ways to save, with scylla-server up and down, and with File (as shipped) and
//    scylla-server as the default: what the dialog shows, whether its hint is right, and which options really save.
// 2. Clicks and key presses from everything off to an option back on.
// 3. What a user sees when the default itself can't work.
// 4. How long the dialog takes to open with everything on and with everything off, in alternating runs.
const { chromium } = require('playwright');
const { mockServer, showRun } = require('./graph-mock');

const url = (process.argv[2] ?? 'http://localhost:4234').replace(/\/$/, '');
const SAMPLES = 20;
const LABELS = { link: 'Link', file: 'File', 'scylla-server': 'scylla-server', png: 'PNG' };
const ALL = Object.keys(LABELS);
const COMBINATIONS = Array.from({ length: 16 }, (_, bits) => ALL.filter((_option, i) => bits & (1 << i)));
const median = (times) => [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)];
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/** A page on Run #12, in a browser that has `off` switched off, and with another default if asked. */
async function openPage(browser, { off = [], defaultOption = 'file' } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await context.addInitScript((flags) => {
    if (!localStorage.getItem('argos.optionsOff')) localStorage.setItem('argos.optionsOff', flags);
  }, JSON.stringify(off.map((option) => `save-graph.${option}`)));
  const page = await context.newPage();
  // Changes the one line that names the default, in the served code
  let changed = 0;
  if (defaultOption !== 'file') {
    await page.route(/graph-page\.component.*\.js/, async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(/defaultOption: "file"/g, () => {
        changed++;
        return `defaultOption: "${defaultOption}"`;
      });
      await route.fulfill({ response, body });
    });
  }
  const server = await mockServer(page);
  await showRun(page, url);
  if (defaultOption !== 'file' && changed !== 1) throw new Error(`Changed the default in ${changed} places, not 1`);
  const dialog = page.getByRole('dialog', { name: 'Save Graph' });
  return { context, page, server, dialog };
}

const openDialog = async ({ page, dialog }) => {
  await page.getByRole('button', { name: 'Save Graph', exact: true }).click();
  await dialog.waitFor();
};

/** The ids of the ways to save the dialog shows. */
const shownIn = async (dialog) => {
  const labels = await dialog.getByRole('heading', { level: 3 }).allTextContents();
  return labels.map((label) => ALL.find((option) => LABELS[option] === label.trim()));
};

/** Presses one way's button and says whether the graph really got saved. */
async function works({ page, server, dialog }, option) {
  const row = dialog.getByRole('listitem').filter({ has: page.getByRole('heading', { name: LABELS[option], exact: true }) });
  const press = () => row.locator('[data-save]').click();
  const answered = () => row.getByRole('status').filter({ hasText: /^\s*(Saved|Not saved|Link copied|This page)/ }).waitFor();
  if (option === 'file' || option === 'png') {
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }).catch(() => null), press()]);
    return download !== null;
  }
  const saved = server.graphs.length;
  if (option === 'link') await page.evaluate(() => navigator.clipboard.writeText(''));
  await press();
  await answered();
  if (option === 'link') return (await page.evaluate(() => navigator.clipboard.readText())).includes('/graph#graph=');
  return server.graphs.length === saved + 1;
}

async function combinations(browser) {
  const cells = ['file', 'scylla-server'].flatMap((defaultOption) => [true, false].map((up) => ({ defaultOption, up })));
  const tally = cells.map(() => ({ right: 0, offers: 0, saves: 0, stuck: [] }));
  for (const [n, on] of COMBINATIONS.entries()) {
    const off = ALL.filter((option) => !on.includes(option));
    // Alternates the order, so no cell always runs first
    for (const c of n % 2 ? [3, 2, 1, 0] : [0, 1, 2, 3]) {
      const { defaultOption, up } = cells[c];
      const session = await openPage(browser, { off, defaultOption });
      session.server.up = up;
      await openDialog(session);
      const { dialog, context } = session;
      const shown = await shownIn(dialog);
      const hint = (await dialog.locator('feature-hint').innerText()).replace(/\s+/g, ' ').trim();
      const buttons = await dialog.locator('feature-hint button').count();
      const hintRight =
        on.length === 4
          ? hint === ''
          : buttons === 4 - shown.length &&
            hint.includes('Every option is switched off') === (on.length === 0) &&
            (on.length > 0 || hint.includes(`the default, ${LABELS[defaultOption]}.`));
      let saving = 0;
      for (const option of shown) if (await works(session, option)) saving++;
      if (same(shown, on.length ? on : [defaultOption]) && hintRight) tally[c].right++;
      if (shown.length > 0) tally[c].offers++;
      if (saving > 0) tally[c].saves++;
      else tally[c].stuck.push(on.join('+') || 'all off');
      await context.close();
    }
  }
  console.log('\n1. All 16 on/off combinations, each option shown pressed and its save checked');
  console.table(
    cells.map(({ defaultOption, up }, c) => ({
      default: defaultOption,
      'scylla-server': up ? 'up' : 'down',
      'right options and hint': `${tally[c].right}/16`,
      'offers something': `${tally[c].offers}/16`,
      'offers one that saves': `${tally[c].saves}/16`,
      'nothing saves with': tally[c].stuck.join(', ') || '-',
    }))
  );
}

async function wayBack(browser) {
  const session = await openPage(browser, { off: ALL });
  const { page, dialog, context } = session;
  // Real mouse clicks and key presses, counted where they land
  await page.evaluate(() => {
    window.__clicks = 0;
    window.__keys = 0;
    addEventListener('pointerdown', () => window.__clicks++, true);
    addEventListener('keydown', () => window.__keys++, true);
  });
  const count = (what) => page.evaluate((w) => window[w], `__${what}`);
  await openDialog(session);
  const toOpen = await count('clicks');
  await dialog.getByRole('button', { name: 'Switch on Link' }).click();
  await dialog.getByRole('button', { name: 'Copy link' }).waitFor();
  const toSwitchOn = await count('clicks');
  await dialog.getByRole('button', { name: 'Copy link' }).click();
  const toUse = await count('clicks');

  await dialog.getByRole('switch', { name: 'Show Link' }).click(); // everything off again
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  const before = await count('keys');
  const save = page.getByRole('button', { name: 'Save Graph', exact: true });
  const focusBack = await save.evaluate((button) => document.activeElement === button);
  await save.focus();
  await page.keyboard.press('Enter');
  await dialog.waitFor();
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
  for (let i = 0; i < 20 && !(await focused())?.startsWith('Switch on'); i++) await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await dialog.getByRole('button', { name: 'Copy link' }).waitFor();
  const keys = (await count('keys')) - before;
  await context.close();
  console.log('\n2. From everything switched off to an option back on');
  console.table({
    'clicks, from the graph page': { count: toSwitchOn, of: 'open the dialog, switch it on' },
    'clicks, with the dialog open': { count: toSwitchOn - toOpen, of: 'switch it on' },
    'clicks, to have saved with it': { count: toUse, of: 'open, switch on, press its button' },
    'key presses, from the Save Graph button': { count: keys, of: 'Enter, Tab to its button, Enter' },
  });
  console.log(`focus went back to Save Graph when the dialog closed: ${focusBack}`);
}

async function brokenDefault(browser) {
  console.log('\n3. Everything off, and the default (scylla-server here) cannot save');
  const failures = {
    'connection refused': (route) => route.abort('connectionrefused'),
    'no such route (404)': (route) => route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' } }),
    'no answer': () => undefined,
  };
  for (const [what, fail] of Object.entries(failures)) {
    const { page, dialog, context, ...session } = await openPage(browser, { off: ALL, defaultOption: 'scylla-server' });
    await page.route(/:8000\/graphs/, fail);
    await openDialog({ page, dialog });
    const start = Date.now();
    await dialog.locator('[data-save]').click();
    await dialog.getByText('Not saved.').waitFor({ timeout: 30000 });
    const seconds = ((Date.now() - start) / 1000).toFixed(1);
    const says = await dialog.locator('[data-result]').innerText();
    // The way out: switch on File, press it
    await dialog.getByRole('button', { name: 'Switch on File' }).click();
    const saved = await works({ page, dialog, ...session }, 'file');
    console.log(`${what}: after ${seconds} s "${says}"; 2 more clicks (switch on File, download it) saved it: ${saved}`);
    await context.close();
  }
}

async function openTimes(browser) {
  const times = { 'everything on': [], 'everything off': [] };
  const sessions = { 'everything on': await openPage(browser), 'everything off': await openPage(browser, { off: ALL }) };
  for (let i = 0; i < SAMPLES; i++) {
    const order = Object.keys(times);
    for (const name of i % 2 ? order.reverse() : order) {
      const { page, dialog } = sessions[name];
      await page.bringToFront();
      times[name].push(
        await page.evaluate(async () => {
          const button = [...document.querySelectorAll('graph button')].find((b) => b.textContent.trim() === 'Save Graph');
          const start = performance.now();
          button.click();
          while (!document.querySelector('save-graph-dialog [data-save]')) await new Promise(requestAnimationFrame);
          return performance.now() - start;
        })
      );
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
    }
  }
  for (const { context } of Object.values(sessions)) await context.close();
  console.log(`\n4. Press to first drawn row, ms (${SAMPLES} each, alternating; rough: other work shares this machine)`);
  console.table(
    Object.fromEntries(
      Object.entries(times).map(([name, t]) => [
        name,
        { median: median(t).toFixed(1), min: Math.min(...t).toFixed(1), max: Math.max(...t).toFixed(1) },
      ])
    )
  );
}

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain'] });
  try {
    await combinations(browser);
    await wayBack(browser);
    await brokenDefault(browser);
    await openTimes(browser);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
