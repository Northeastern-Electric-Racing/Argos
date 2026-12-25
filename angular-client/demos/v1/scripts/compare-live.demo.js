// covers: pages/graph-page/graph/ pages/graph-page/graph-page.component
// compare-live: a past Run's graph kept under live data on the graph page, sliding along as the live window scrolls
// (spike #1142). No backend needed: fake-scylla.js answers for scylla-server with a past Run and a live car.
const fake = require('./fake-scylla');

let live;
const plot = (h) => h.page.locator('graph canvas[role="img"]');

module.exports = {
  title: 'A past Run under a scrolling live graph',
  route: `/graph?topics=${encodeURIComponent(fake.TOPICS.join(','))}`,
  viewport: { width: 1440, height: 900 },
  ready: async (h) => {
    const { page } = h;
    live = await fake.install(page);
    // A short window, so a 30-second demo scrolls well past it
    await page.getByLabel('X (sec):').fill('12');
    await page.getByRole('button', { name: 'Select Run' }).click();
    await page.getByRole('button', { name: 'Select this Run' }).click();
    await page.getByRole('button', { name: 'Compare Live', disabled: false }).waitFor();
    await h.wait(800);
  },
  steps: [
    {
      name: 'A past Run',
      caption: 'Run #12, three minutes from yesterday, on the graph page.',
      run: async (h) => {
        await h.dwell(2000);
      },
    },
    {
      name: 'Compare Live',
      caption:
        'Compare Live keeps it as thin lines under a live graph, from its first sample. The two scroll together: the saved lines slide, rather than being redrawn every frame.',
      run: async (h) => {
        await h.click(h.page.getByRole('button', { name: 'Compare Live' }));
        live.start();
        await h.park(1000, 860);
        await h.wait(9000);
      },
    },
    {
      name: 'A peak comes in',
      caption: "The y-axis makes room for the saved Run's current peak before it scrolls into view.",
      run: async (h) => {
        await h.wait(6500);
      },
    },
    {
      name: 'Look back',
      caption: 'Shift-drag still pans back. All of the saved Run is there; live data is kept for the window alone, as before.',
      run: async (h) => {
        await h.page.keyboard.down('Shift');
        await h.drag(plot(h), 1250, 500);
        await h.page.keyboard.up('Shift');
        await h.wait(300);
        await h.dwell(1200);
      },
    },
    {
      name: 'Back to live',
      caption: 'Double-click returns to the newest data, with the saved lines in place at once.',
      run: async (h) => {
        const { x, y, width, height } = await plot(h).boundingBox();
        await h.page.mouse.dblclick(x + width / 2, y + height / 2);
        // The zoom plugin ignores the pointer for half a second after a press, so a move now would leave the hover on
        await h.wait(600);
        await h.park(1000, 860);
        await h.wait(200);
        await h.dwell(1800);
      },
    },
    {
      name: 'Remove Saved',
      caption: 'Remove Saved leaves the live graph as it was.',
      run: async (h) => {
        await h.click(h.page.getByRole('button', { name: 'Remove Saved' }));
        await h.wait(300);
        await h.dwell(1200);
      },
    },
  ],
};
