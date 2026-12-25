// covers: pages/graph-page/graph/saved- pages/overlay-bench/launch-runs
// drag-saved-graph: lining a saved graph up with a live Run that launched at another moment, by dragging it along the
// time axis (#1133), on synthetic data: two Runs of the same drive, the live car away 6.33 s after the saved one. No
// backend needed; the page's requests to other origins are blocked. Every step uses real mouse and keyboard input.
const VIEW_S = 60;
const SAVED_LAUNCH_S = 8.04;
const LIVE_LAUNCH_S = 14.37;
/** Off the plot, so no tooltip covers the launches. */
const CLEAR = [1200, 80];

const lane = (h) => h.page.getByRole('slider', { name: 'Saved graph shift' });

/** A point at `seconds` into the full view: on the lane, or on the plot with `plot` (0 its top, 1 its bottom). */
async function at(h, seconds, plot) {
  const box = await lane(h).boundingBox();
  const canvas = await h.page.locator('graph canvas:not([data-layer])').boundingBox();
  const y = plot === undefined ? box.y + box.height / 2 : canvas.y + 10 + plot * (canvas.height - 110);
  return { x: box.x + (seconds / VIEW_S) * box.width, y };
}

/** Drags from one point to another at a hand's pace, pausing before letting go. */
async function dragBetween(h, from, to, { key, steps = 60, hold = 0 } = {}) {
  await h.park(from.x, from.y);
  await h.dwell(400);
  if (key) await h.page.keyboard.down(key);
  await h.page.mouse.down();
  await h.dwell(300);
  await h.page.mouse.move(to.x, to.y, { steps });
  await h.dwell(hold);
  await h.page.mouse.up();
  if (key) await h.page.keyboard.up(key);
}

module.exports = {
  title: 'Dragging a saved graph into line with live data',
  route: '/overlay-bench?saved=1&runs=launch',
  viewport: { width: 1440, height: 900 },
  ready: async (h) => {
    const { page } = h;
    const origin = new URL(page.url()).origin;
    await page.context().route((url) => url.origin !== origin, (route) => route.abort());
    await page.context().routeWebSocket(/\/socket\.io\//, (ws) => ws.close());
    // An alt-drag's mouse events are cancelled, which the video's drawn cursor follows: give it the pointer's instead
    await page.addInitScript(() => {
      for (const [from, to] of [['pointerdown', 'mousedown'], ['pointermove', 'mousemove'], ['pointerup', 'mouseup']]) {
        addEventListener(from, ({ altKey, clientX, clientY }) => {
          if (altKey) window.dispatchEvent(new MouseEvent(to, { clientX, clientY }));
        }, true);
      }
    });
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 120_000 });
    // Until the live car has launched
    await h.wait((LIVE_LAUNCH_S + 5) * 1000);
  },
  steps: [
    {
      name: 'Two Runs that do not line up',
      caption: 'Thin lines: the saved Run. Thick lines: live data. The live car launched about 6 s later than the saved one.',
      run: async (h) => {
        await h.park(...CLEAR);
        await h.dwell(4000);
      },
    },
    {
      name: 'Drag the saved graph',
      caption:
        'Dragging its bar, above the plot, slides the whole saved graph. A line drops from the pointer to aim with, and the shift shows beside it.',
      run: async (h) => {
        // Let go a little short, as a quick drag would
        await dragBetween(h, await at(h, SAVED_LAUNCH_S), await at(h, LIVE_LAUNCH_S - 0.4), { hold: 900 });
        await h.dwell(1200);
      },
    },
    {
      name: 'Zoom in on the launch',
      caption: 'A drag on the plot still zooms. Up close, the launches are 0.4 s apart.',
      run: async (h) => {
        await dragBetween(h, await at(h, LIVE_LAUNCH_S - 2, 0.3), await at(h, LIVE_LAUNCH_S + 3, 0.6), { steps: 30 });
        await h.dwell(1800);
      },
    },
    {
      name: 'Fine-tune it on the plot',
      caption: 'Alt-drag takes hold of the saved lines themselves; arrow keys on the bar move them 0.1 s.',
      run: async (h) => {
        // 5 s are in view now: the live launch 2 s in, the saved one 0.4 s before it
        const { x: left } = await at(h, 0);
        const { x: right, y } = await at(h, VIEW_S, 0.55);
        const x = (seconds) => left + ((right - left) * seconds) / 5;
        await dragBetween(h, { x: x(1.6), y }, { x: x(2), y }, { key: 'Alt', hold: 1200 });
        await h.park(...CLEAR);
        await h.dwell(2000);
      },
    },
    {
      name: 'The Runs, lined up',
      caption: 'Zoomed back out, the live lines plot along the saved ones. The saved points are as they were recorded.',
      run: async (h) => {
        await h.click(h.page.getByRole('button', { name: 'Reset Zoom' }));
        await h.park(...CLEAR);
        await h.dwell(5000);
      },
    },
    {
      name: 'Put it back',
      caption: 'Reset Shift puts the saved graph back exactly where it started.',
      run: async (h) => {
        await h.click(h.page.getByRole('button', { name: 'Reset Shift' }));
        await h.park(...CLEAR);
        await h.dwell(2500);
      },
    },
  ],
};
