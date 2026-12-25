// covers: graph-page/saved-graphs/
// saved-graphs-on-disk: compares five saved Runs on the graph page, each 1.2M points kept on this browser's disk, then
// again with the server gone (spike #1139). No backend: a stand-in answers for scylla-server with one synthetic Run, and
// the dev-only /graph-storage-bench page saves the other graphs. Needs a dev build (ng serve).
const SPEED = 'VCU/CarState/Speed';
const RUN = { id: 106, driverName: 'Demo', locationName: 'Test Track', notes: '', time: 1795100000000 };

/** The stand-in server; set to true to have it gone. */
const server = { gone: false };

/** 20 minutes of the Run's speed at 100 Hz, as scylla-server's JSON: laps like the saved Runs', with noise. */
function runData() {
  const points = [];
  for (let i = 0; i < 120_000; i++) {
    const lap = ((i * 10) % 75_000) / 75_000;
    const speed = 35 + 13 * Math.sin(lap * 4 * Math.PI) + 7 * Math.sin(lap * 10 * Math.PI + 1);
    points.push(`{"time":${RUN.time + i * 10},"values":[${(speed + Math.random() - 0.5).toFixed(4)}]}`);
  }
  return `[${points.join()}]`;
}

async function answer(route, origin) {
  const url = new URL(route.request().url());
  if (url.origin === origin) return route.fallback();
  if (server.gone || url.pathname.startsWith('/socket.io')) return route.abort();
  const body = {
    datatypes: () => JSON.stringify([{ name: SPEED, unit: 'mph' }]),
    runs: () => JSON.stringify([RUN]),
    data: runData,
  }[url.pathname.split('/')[1]];
  return route.fulfill({
    contentType: 'application/json',
    headers: { 'access-control-allow-origin': '*' },
    body: body ? body() : '[]',
  });
}

/** In the page: a corner note of how many points are open, and how much of them is in memory. */
function note() {
  setInterval(() => {
    const page = document.querySelector('graph-page');
    const saved = page && window.ng?.getComponent(page)?.saved;
    if (!saved) return;
    let box = document.getElementById('demo-note');
    if (!box) {
      box = document.createElement('div');
      box.id = 'demo-note';
      box.style.cssText =
        'position:fixed;left:16px;bottom:16px;z-index:2147483647;pointer-events:none;padding:10px 14px;border-radius:8px;' +
        'background:rgba(0,0,0,.82);border:1px solid #555;color:#fff;font:600 15px/1.5 Roboto,sans-serif;white-space:pre;';
      document.body.appendChild(box);
    }
    const points = saved.open().reduce((sum, { graph }) => sum + graph.points, 0);
    box.textContent =
      `Saved points open: ${(points / 1e6).toFixed(1)}M\n` + `In memory: ${(saved.heldBytes() / 1e6).toFixed(1)} MB`;
  }, 100);
}

const menu = (h) => h.page.getByRole('button', { name: 'Saved Graphs', exact: true });
const panel = (h) => h.page.getByRole('dialog', { name: 'Saved graphs' });
const pickTopic = async (h, topic) => {
  await h.pick(h.page.getByRole('combobox', { name: 'Topic to compare' }), topic);
  await h.park(760, 520);
  await h.wait(300);
};
const canvas = (h) => h.page.locator('graph canvas:not([data-layer])');

/** Drags across part of the plot, from one share of its width to another, which zooms to it. */
async function dragZoom(h, from, to) {
  const box = await canvas(h).boundingBox();
  const x = (share) => box.x + 50 + (box.width - 90) * share;
  await h.moveTo(canvas(h), { dx: x(from) - box.x - box.width / 2, dy: -40 });
  await h.page.mouse.down();
  await h.page.mouse.move(x(to), box.y + box.height / 2 - 10, { steps: 20 });
  await h.page.mouse.up();
  await h.wait(150); // finer points are read from disk and drawn
}

module.exports = {
  title: "Five saved Runs, open from the browser's disk",
  route: '/graph-storage-bench',
  viewport: { width: 1440, height: 900 },
  ready: async (h) => {
    const { page } = h;
    const { origin } = new URL(page.url());
    server.gone = false;
    await page.context().route(() => true, (route) => answer(route, origin));
    await page.context().routeWebSocket(/\/socket\.io\//, (ws) => ws.close());
    await page.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 60000 });
    await page.evaluate(() => window.graphStorageBench.seed(5));
    await page.addInitScript(note);
    await page.goto(`${origin}/graph?topics=${SPEED}`);
    await h.click(page.getByRole('button', { name: 'Select Run' }));
    await h.click(page.getByRole('region', { name: 'Runs' }).getByRole('button', { name: 'Select this Run' }));
    await page.getByRole('button', { name: 'Save CSV' }).and(page.locator(':enabled')).waitFor({ timeout: 30000 });
  },
  steps: [
    {
      name: 'Save the Run on screen',
      caption: "Saved Graphs keeps the graph on screen on this browser's disk, every point as it is.",
      run: async (h) => {
        await h.dwell(400);
        await h.click(menu(h));
        await h.click(panel(h).getByRole('button', { name: 'Save', exact: true }));
        await panel(h).getByRole('switch', { name: 'Show Run #106' }).waitFor();
        await h.dwell(900);
      },
    },
    {
      name: 'Open five saved Runs',
      caption: 'Five Runs of 1.2M points each, recorded on different days and drawn from the same start. About 8 MB of them is in memory.',
      run: async (h) => {
        for (const n of [101, 102, 103, 104, 105]) {
          await h.click(panel(h).getByRole('switch', { name: `Show Run ${n}` }));
        }
        await h.key('Escape');
        await h.park(760, 520);
        await h.wait(300);
        await h.dwell(300);
      },
    },
    {
      name: 'Compare one topic',
      caption: "Pick a topic to compare. Each Run has its color; the Run on screen, from the server, is the thick line.",
      run: async (h) => {
        // The toast that said the graph was saved covers the picker for a moment
        await h.page.locator('ui-toast-host').getByText('Graph Saved').waitFor({ state: 'hidden' });
        await pickTopic(h, SPEED);
        await h.dwell(1800);
      },
    },
    {
      name: 'Zoom to every point',
      caption: 'Each drag reads only the part in view, down to a second with all 100 original points a line.',
      run: async (h) => {
        await dragZoom(h, 0.4, 0.5);
        await h.dwell(900);
        await dragZoom(h, 0.4, 0.5);
        await h.dwell(900);
        await dragZoom(h, 0.45, 0.55);
        await h.dwell(2200);
      },
    },
    {
      name: 'Without the server',
      caption: 'The server is gone and the page reloaded: the same five Runs are open again, from disk.',
      run: async (h) => {
        server.gone = true;
        await h.page.reload();
        await h.page.getByText("Can't reach scylla-server").waitFor();
        await h.page.locator('open-graphs-bar li').nth(4).waitFor();
        await h.wait(300);
        // The toast about the server covers the end of the bar for a moment
        await h.page.locator('ui-toast-host').getByText('Failed to fetch').waitFor({ state: 'hidden' });
        await pickTopic(h, SPEED);
        await dragZoom(h, 0.3, 0.4);
        await h.dwell(1800);
      },
    },
  ],
};
