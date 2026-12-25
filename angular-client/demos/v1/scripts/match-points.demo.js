// covers: pages/graph-page/graph/ pages/overlay-bench/
// match-points: lining a saved graph up with live data by clicking the same moment on each (#1134), on two synthetic
// Runs whose cars launch at different times. No backend needed; the page's requests to other origins are blocked.
// The Runs are the same for a seed and start at the plot's left edge, so their launches are always at the same places.
const SEED = 6;
/** Where things are on the graph once zoomed to its first 2.5 minutes, in pixels from its left and top. */
const SAVED_LAUNCH = 478;
const LIVE_LAUNCH = 631;
const THROTTLE_Y = 575;
const graph = (h) => h.page.locator('graph canvas:not([data-layer])');
const button = (h, name) => h.page.getByRole('button', { name, exact: true });
const status = (h, text) => h.page.getByRole('status').filter({ hasText: text }).waitFor({ timeout: 10_000 });
/** Moves the pointer to a place on the graph, in pixels from its left and top. */
const point = async (h, x, y, steps = 30) => {
  const box = await graph(h).boundingBox();
  await h.page.mouse.move(box.x + x, box.y + y, { steps });
};
/** Rests the pointer above the graph, where no tooltip covers it. */
const rest = (h) => point(h, 650, -18, 15);
const press = async (h) => {
  await h.page.mouse.down();
  await h.dwell(70);
  await h.page.mouse.up();
  await h.wait(200);
};
/** Drags a zoom box across the graph. */
const zoom = async (h, from, to, y) => {
  await point(h, from, y);
  await h.page.mouse.down();
  await point(h, (from + to) / 2, y, 15);
  await point(h, to, y, 15);
  await h.dwell(200);
  await h.page.mouse.up();
  await h.wait(300);
};

module.exports = {
  title: 'Match a point on each graph',
  route: `/overlay-bench?saved=1&runs=clean&seed=${SEED}`,
  viewport: { width: 1440, height: 900 },
  ready: async (h) => {
    const { page } = h;
    const { origin } = new URL(page.url());
    await page.context().route((url) => url.origin !== origin, (route) => route.abort());
    await page.context().routeWebSocket(/\/socket\.io\//, (ws) => ws.close());
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 120_000 });
  },
  steps: [
    {
      name: 'Two Runs that do not line up',
      caption:
        'The saved graph (thin lines) starts where live plotting (thick lines) starts, but this time the car launched 17 s later. Zoomed in to the first 2.5 minutes, the same launch sits in two places.',
      run: async (h) => {
        await h.dwell(1200);
        await zoom(h, 45, 209, 330);
        await rest(h);
        await h.dwell(3500);
      },
    },
    {
      name: 'Click the launch on the saved graph',
      caption:
        'Match Points asks for a moment on the saved graph. The line under the pointer turns white, and a dot marks where the click will land: the launch itself, a few pixels from the pointer.',
      run: async (h) => {
        await h.click(button(h, 'Match Points'));
        await h.dwell(900);
        await point(h, SAVED_LAUNCH + 60, THROTTLE_Y - 60);
        await point(h, SAVED_LAUNCH + 5, THROTTLE_Y, 25);
        await h.wait(200);
        await h.dwell(1800);
      },
    },
    {
      name: 'Click the same launch on the live graph',
      caption:
        'Now only that topic\'s live line is lit. The flag says how far the saved graph would move from here; the click makes it so.',
      run: async (h) => {
        await press(h);
        await status(h, '2 of 2');
        await h.dwell(900);
        await point(h, LIVE_LAUNCH - 4, THROTTLE_Y, 45);
        await h.wait(200);
        await h.dwell(2200);
      },
    },
    {
      name: 'The Runs line up',
      caption: 'One redraw slides the whole saved graph 17 s later. Its own times and values are untouched.',
      run: async (h) => {
        await press(h);
        await status(h, 'Saved graph moved');
        await rest(h);
        await h.dwell(4000);
      },
    },
    {
      name: 'Up close',
      caption: 'Zoomed in to 10 s around the launch, the two still meet.',
      run: async (h) => {
        await zoom(h, LIVE_LAUNCH - 45, LIVE_LAUNCH + 45, 330);
        await rest(h);
        await h.dwell(3500);
      },
    },
    {
      name: 'Put it back',
      caption: 'A double-click resets the zoom as before, and Reset Shift puts the saved graph back where it was.',
      run: async (h) => {
        await point(h, 700, 330);
        await h.page.mouse.dblclick(...(await graph(h).boundingBox().then(({ x, y }) => [x + 700, y + 330])));
        await h.wait(300);
        await h.dwell(700);
        await zoom(h, 45, 209, 330);
        await rest(h);
        await h.dwell(700);
        await h.click(button(h, 'Reset Shift'));
        await status(h, 'Saved graph not moved');
        await h.dwell(3000);
      },
    },
  ],
};
