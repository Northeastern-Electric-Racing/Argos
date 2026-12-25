// covers: pages/graph-page/saved-graphs/ pages/graph-page/graph/ api/saved-graph.api
// saved-graphs: comparing five saved 20-minute Runs on the graph page, whose points stay on scylla-server (#1140). Needs
// this branch's scylla-server with the benchmark's graphs saved on it, and SCYLLA_URL if it isn't on port 8000:
//   node bench/saved-graphs-bench.mjs seed --api http://localhost:8000 --graphs 5
// The line in the corner counts what scylla-server sent for the saved graphs.
const SCYLLA_URL = process.env.SCYLLA_URL ?? 'http://localhost:8000';
const GRAPHS = ['Bench 01', 'Bench 02', 'Bench 03', 'Bench 04', 'Bench 05'];

/** Shows how much each view took, under the comparison table. */
async function countViews(page) {
  let total = 0;
  page.on('response', async (response) => {
    if (!response.url().includes('/graphs/view')) return;
    const { length } = await response.body().catch(() => []);
    if (!length) return;
    total += length;
    const text = `scylla-server sent ${Math.round(length / 1e3)} KB for this view, ${(total / 1e6).toFixed(1)} MB in all`;
    await page.evaluate((text) => {
      const line = document.getElementById('demo-sent') ?? document.body.appendChild(document.createElement('div'));
      line.id = 'demo-sent';
      line.textContent = text;
      line.style.cssText =
        'position:fixed;right:16px;bottom:3px;z-index:2147483647;pointer-events:none;' +
        'color:#fff;font:600 12px/1.4 ui-monospace,Menlo,monospace;';
    }, text);
  });
}

const status = (page, text) => page.locator('saved-comparison').getByText(text).waitFor({ timeout: 20_000 });
const button = (page, name) => page.getByRole('button', { name, exact: true });

/** Drags across the plot, from one fraction of its width to another. */
async function dragAcross(h, from, to) {
  const box = await h.page.locator('graph canvas:not([data-layer])').boundingBox();
  const x = (fraction) => box.x + 50 + fraction * (box.width - 90);
  const y = box.y + box.height * 0.45;
  await h.page.mouse.move(x(from), y, { steps: 15 });
  await h.dwell(200);
  await h.page.mouse.down();
  await h.page.mouse.move(x(to), y, { steps: 25 });
  await h.dwell(150);
  await h.page.mouse.up();
}

module.exports = {
  title: 'Comparing saved graphs that stay on the server',
  route: '/graph',
  viewport: { width: 1440, height: 900 },
  ready: async (h) => {
    const { page } = h;
    await page.route('**/env.js', (route) =>
      route.fulfill({ contentType: 'text/javascript', body: `window.__env = { BACKEND_URL: '${SCYLLA_URL}' };` })
    );
    await countViews(page);
    await page.reload();
    await button(page, 'Saved Graphs').waitFor();
    // Room for the plot
    await button(page, 'Tog Sidebar').click();
  },
  steps: [
    {
      name: 'Open five saved Runs',
      caption:
        'Five saved 20-minute Runs, 6 million points, opened together. scylla-server sends each line thinned to the width of the plot.',
      run: async (h) => {
        await h.click(button(h.page, 'Saved Graphs'));
        for (const name of GRAPHS) await h.click(h.page.getByRole('checkbox', { name }));
        await h.dwell(300);
        await h.key('Escape');
        await status(h.page, 'Thinned to the screen');
        await h.dwell(2200);
      }
    },
    {
      name: 'One topic, five Runs',
      caption: 'The table is the legend: a row per Run, a column per topic. Only the topics shown are fetched.',
      run: async (h) => {
        await h.click(button(h.page, 'Hide Topics'));
        await h.click(h.page.getByTitle('Show MPU/State/Speed'));
        await status(h.page, 'Thinned to the screen');
        await h.dwell(2200);
      }
    },
    {
      name: 'Zoom in',
      caption: 'A zoom redraws at once from what the browser holds, then sharpens as the server answers.',
      run: async (h) => {
        await dragAcross(h, 0.3, 0.5);
        await status(h.page, 'Thinned to the screen');
        await h.dwell(2000);
      }
    },
    {
      name: 'Line two Runs up',
      caption: 'Shift moves one Run against the others: 6.8 s puts Bench 01 on Bench 02. Its points keep their own times.',
      run: async (h) => {
        await h.click(h.page.getByRole('spinbutton', { name: 'Shift Bench 01 by seconds' }));
        await h.key('ControlOrMeta+a');
        await h.type('6.8');
        await h.key('Enter');
        await status(h.page, 'Thinned to the screen');
        await h.dwell(2400);
      }
    },
    {
      name: 'Every saved point',
      caption: "Close in, every point is there, exactly as saved. Hovering reads each Run's value.",
      run: async (h) => {
        await dragAcross(h, 0.4, 0.5);
        await h.dwell(600);
        await dragAcross(h, 0.4, 0.5);
        await status(h.page, 'Every saved point in view');
        await h.dwell(700);
        const box = await h.page.locator('graph canvas:not([data-layer])').boundingBox();
        await h.page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.45, { steps: 60 });
        await h.dwell(1800);
      }
    },
    {
      name: 'Back to the whole Runs',
      caption: 'A double-click goes back without asking the server: the whole view is still held.',
      run: async (h) => {
        const plot = h.page.locator('graph canvas:not([data-layer])');
        await h.moveTo(plot);
        await plot.dblclick();
        await status(h.page, 'Thinned to the screen');
        await h.dwell(2500);
      }
    }
  ]
};
