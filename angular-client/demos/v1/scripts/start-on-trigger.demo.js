// covers: graph/trigger overlay-bench/two-runs
// start-on-trigger: lining a live Run up with a saved one by starting live plotting on a trigger (#1135), on synthetic
// pairs of Runs that launch at different moments. No backend needed; the page's requests to other origins are blocked.
const button = (h, name) => h.page.getByRole('button', { name, exact: true });

/** Opens a new live Run over a saved one; the live car launches `launch` seconds in. The saved Run goes by the seed. */
async function openRuns(h, runs, launch) {
  const { page } = h;
  await page.goto(`${new URL(page.url()).origin}/overlay-bench?runs=${runs}&seed=2&launch=${launch}`);
  await page.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 120_000 });
}

/** Rests the pointer below the plot, so no crosshair or tooltip covers it. */
const rest = (h) => h.park(720, 890);

module.exports = {
  title: 'Start live plotting on a trigger',
  route: '/overlay-bench?runs=clean&seed=2&launch=9',
  viewport: { width: 1440, height: 900 },
  ready: async (h) => {
    const { page } = h;
    const { origin } = new URL(page.url());
    await page.context().route((url) => url.origin !== origin, (route) => route.abort());
    await page.context().routeWebSocket(/\/socket\.io\//, (ws) => ws.close());
    await openRuns(h, 'clean', 9);
    await h.wait(5000);
  },
  steps: [
    {
      name: 'Two Runs that don’t line up',
      caption: 'The saved graph starts where live plotting starts, but the live car (thick lines) launches 3.2 s later than it did in the saved Run.',
      run: async (h) => {
        await h.wait(6000);
        await h.dwell(1500);
      },
    },
    {
      name: 'Arm the trigger',
      caption: 'The next try: "Start on trigger" suggests the pedal rising past its middle and rings where the saved graph does that. Armed, live plotting waits.',
      run: async (h) => {
        await openRuns(h, 'clean', 12);
        await h.dwell(1000);
        await h.click(button(h, 'Start on trigger'));
        await h.dwell(2500);
        await h.click(button(h, 'Arm trigger'));
        await rest(h);
        await h.dwell(1000);
      },
    },
    {
      name: 'It fires at the launch',
      caption: 'The live pedal rises past 50: the saved graph moves 6.21 s later, all its lines together, and the live lines start on top of it.',
      run: async (h) => {
        await button(h, 'Put back').waitFor({ timeout: 20_000 });
        await h.wait(3000);
        await h.dwell(1500);
      },
    },
    {
      name: 'Zoom in on the crossing',
      caption: 'Zoomed in with a drag: both launches cross the level at the same moment.',
      run: async (h) => {
        const { x, y, height } = await h.page.locator('graph canvas:not([data-layer])').boundingBox();
        await h.page.mouse.move(x + 190, y + height / 2, { steps: 10 });
        await h.page.mouse.down();
        await h.page.mouse.move(x + 280, y + height / 2, { steps: 20 });
        await h.page.mouse.up();
        await rest(h);
        await h.wait(300);
        await h.dwell(3000);
      },
    },
    {
      name: 'Put it back',
      caption: 'Put back: the saved graph returns to where it started, and the launches are apart again.',
      run: async (h) => {
        await h.click(button(h, 'Reset Zoom'));
        await h.dwell(500);
        await h.click(button(h, 'Put back'));
        await rest(h);
        await h.wait(300);
        await h.dwell(2500);
      },
    },
    {
      name: 'A messy pair',
      caption: 'Three saved launches, noise, glitches to full scale, gaps in the data and a slower live car: the glitches don’t set it off, the launch does.',
      run: async (h) => {
        await openRuns(h, 'messy', 8);
        await h.click(button(h, 'Start on trigger'));
        await h.dwell(1200);
        await h.click(button(h, 'Arm trigger'));
        await rest(h);
        await button(h, 'Put back').waitFor({ timeout: 20_000 });
        await h.wait(4000);
        await h.dwell(1500);
      },
    },
  ],
};
