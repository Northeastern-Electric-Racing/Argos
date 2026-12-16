// covers: pages/overlay-bench/
// overlay-bench: live data plotting over a saved graph (#842's overlay spikes), on synthetic data: ten topics at
// 100 Hz over a 20-minute saved graph. No backend needed; the page's requests to other origins are blocked.
// Zooming centres on the middle of the view unless the branch zooms about the saved graph's start.
const ZOOM_ABOUT_START = false;
const bench = (page, fn, arg) => page.evaluate(fn, arg);
module.exports = {
  title: 'Live data over a saved graph',
  route: '/overlay-bench?saved=1',
  viewport: { width: 1440, height: 900 },
  ready: async (h) => {
    const { page } = h;
    const origin = new URL(page.url()).origin;
    await page.context().route((url) => url.origin !== origin, (route) => route.abort());
    await page.context().routeWebSocket(/\/socket\.io\//, (ws) => ws.close());
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 120_000 });
  },
  steps: [
    {
      name: 'The saved graph',
      caption: 'A 20-minute saved graph (ten topics, 1.2M points) fills the window; live plotting starts at its left edge.',
      run: async (h) => {
        await h.dwell(3500);
      },
    },
    {
      name: 'Zoom to the live edge',
      caption: 'Zoomed to the first minute: live lines grow over the saved ones at 100 Hz.',
      run: async (h) => {
        await bench(h.page, () => window.overlayBench.zoom(20));
        if (!ZOOM_ABOUT_START) await bench(h.page, () => window.overlayBench.pan(-570_000));
        await h.wait(500);
        await h.dwell(7000);
      },
    },
    {
      name: 'Pan through the saved graph',
      caption: 'Panning a minute at a time; the saved layer follows the live chart.',
      run: async (h) => {
        for (let i = 0; i < 3; i++) {
          await bench(h.page, () => window.overlayBench.pan(60_000));
          await h.wait(300);
          await h.dwell(1200);
        }
        await bench(h.page, () => window.overlayBench.pan(-180_000));
        await h.wait(300);
        await h.dwell(2500);
      },
    },
    {
      name: 'Back to the full 20 minutes',
      caption: 'Reset to the whole saved graph.',
      run: async (h) => {
        await bench(h.page, () => window.overlayBench.reset());
        await h.wait(300);
        await h.dwell(2500);
      },
    },
  ],
};
