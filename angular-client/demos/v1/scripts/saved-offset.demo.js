// covers: pages/graph-page/graph/saved-offset pages/overlay-bench/two-runs
// saved-offset: lining a saved graph up with live data by nudging it exact amounts (#1136), on two synthetic Runs whose
// cars launched 11.8 s apart. No backend needed; the page's requests to other origins are blocked.
const nudge = (h, name) => h.click(h.page.getByRole('button', { name }));
const plot = (h) => h.page.locator('graph canvas:not([data-layer])');
/** The mouse position over the plot, as fractions of its width and the canvas's height. */
const over = async (h, x, y) => {
  const box = await plot(h).boundingBox();
  const { left, right } = await h.page.evaluate(() => window.overlayBench.xAxis());
  return [box.x + left + x * (right - left), box.y + y * box.height];
};
const point = async (h, x, y) => h.page.mouse.move(...(await over(h, x, y)), { steps: 25 });

module.exports = {
  title: 'Nudge the saved graph into line',
  route: '/overlay-bench?runs=clean&seed=1',
  viewport: { width: 1440, height: 900 },
  ready: async (h) => {
    const { page } = h;
    const origin = new URL(page.url()).origin;
    await page.context().route((url) => url.origin !== origin, (route) => route.abort());
    await page.context().routeWebSocket(/\/socket\.io\//, (ws) => ws.close());
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: 120_000 });
    await h.wait(500); // the live data plotted so far
  },
  steps: [
    {
      name: 'Two Runs out of line',
      caption:
        'The saved graph (thin, faint) starts where live plotting starts, but its car launched about 12 s before the live one (thick).',
      run: async (h) => {
        await h.dwell(1500);
        await point(h, 0.168, 0.35); // the saved launch
        await h.dwell(900);
        await point(h, 0.264, 0.35); // the live one
        await h.dwell(1500);
      },
    },
    {
      name: 'Nudge it with the buttons',
      caption: 'One +10 s and two +1 s: the whole saved graph slides 12 s later, by exactly what each button says.',
      run: async (h) => {
        await nudge(h, '+10 s');
        await h.dwell(1000);
        await nudge(h, '+1 s');
        await h.dwell(700);
        await nudge(h, '+1 s');
        await h.dwell(1500);
      },
    },
    {
      name: 'Zoom in on the launch',
      caption: 'Dragging still zooms. Up close, the saved launch is still about 0.2 s late.',
      run: async (h) => {
        await point(h, 0.24, 0.3);
        await h.page.mouse.down();
        await h.page.mouse.move(...(await over(h, 0.29, 0.6)), { steps: 25 });
        await h.page.mouse.up();
        await h.wait(300);
        await h.dwell(2200);
      },
    },
    {
      name: 'Type an offset',
      caption: 'Typing 11.8 and Enter sets the offset outright.',
      run: async (h) => {
        await h.click(h.page.getByRole('spinbutton', { name: 'Saved graph offset in seconds' }));
        await h.park(900, 105); // beside the controls, off the field and the plot
        await h.dwell(300);
        await h.type('11.8');
        await h.dwell(400);
        await h.key('Enter');
        await h.dwell(1200);
      },
    },
    {
      name: 'Finish with the arrow keys',
      caption: 'Down arrow twice, 0.01 s each: +11.78 s, and the saved launch is under the live one.',
      run: async (h) => {
        await h.key('ArrowDown');
        await h.dwell(500);
        await h.key('ArrowDown');
        await h.dwell(2200);
      },
    },
    {
      name: 'Lined up',
      caption: 'Double-click for the whole Run: live data now plots along the saved graph. Its points never changed, only where it sits.',
      run: async (h) => {
        await point(h, 0.8, 0.2);
        await h.page.mouse.dblclick(...(await over(h, 0.8, 0.2)));
        await h.wait(300);
        await h.dwell(5000);
      },
    },
    {
      name: 'Put it back',
      caption: 'Reset Offset returns the saved graph to where live plotting starts.',
      run: async (h) => {
        await nudge(h, 'Reset Offset');
        await h.dwell(3000);
      },
    },
  ],
};
