// covers: pages/graph-page/graph/
// saved-gap-hover: hovering a live Run over a saved one reads both and the gap between them (#1143), on the real graph
// page with synthetic data (graph-page-mock.js). No backend needed. Needs a development build.
const mock = require('./graph-page-mock');

/** Where a time (s into the Run) and a value are on the page. */
async function pointAt(page, seconds, value) {
  const box = await page.locator('graph canvas:not([data-layer])').boundingBox();
  const at = await page.evaluate(
    ([seconds, value]) => {
      const { scales } = window.ng.getComponent(document.querySelector('graph')).chart;
      const start = window.ng.getComponent(document.querySelector('graph-page')).savedWindow().min;
      return [scales.x.getPixelForValue(start + seconds * 1000), scales.y.getPixelForValue(value)];
    },
    [seconds, value],
  );
  return { x: box.x + at[0], y: box.y + at[1] };
}

let pointer = { x: 700, y: 300 };
/** Moves the pointer to a time and value at a steady pace, taking `ms`. */
async function glide(h, [seconds, value], ms) {
  const from = pointer;
  pointer = await pointAt(h.page, seconds, value);
  const start = Date.now();
  for (let share = 0; share < 1; ) {
    share = Math.min(1, (Date.now() - start) / ms);
    await h.page.mouse.move(from.x + (pointer.x - from.x) * share, from.y + (pointer.y - from.y) * share);
    await h.dwell(8);
  }
  await h.wait(100);
}

module.exports = {
  title: 'Live, saved and the gap between them on hover',
  route: mock.route,
  viewport: { width: 1440, height: 900 },
  ready: async (h) => {
    await mock.start(h.page);
    await h.wait(500);
  },
  steps: [
    {
      name: 'A live Run over a saved one',
      caption: 'Thick lines plot live; the thin ones are a saved Run of the same four topics.',
      run: async (h) => {
        await h.dwell(2500);
      },
    },
    {
      name: 'Hover for live, saved and the gap',
      caption: 'Each topic’s live value, the saved line at the same moment, and live minus saved. A dot marks live, a ring saved.',
      run: async (h) => {
        await glide(h, [4, 60], 700);
        await glide(h, [15, 45], 4000);
        await h.dwell(800);
      },
    },
    {
      name: 'See what it was read from',
      caption: 'The bottom line says which two saved samples the value is read between, for the topic nearest the pointer.',
      run: async (h) => {
        await glide(h, [15, 108], 1500);
        await h.dwell(2200);
      },
    },
    {
      name: 'Too small to call',
      caption: 'Live is between the two saved samples, so this gap is grey and marked ≈: it could be either way.',
      run: async (h) => {
        await glide(h, [8.3, 7], 1200);
        await h.dwell(2600);
      },
    },
    {
      name: 'No value where none was saved',
      caption: 'The saved Run lost 6 s of current. A line is drawn across, but nothing was measured, so no value is shown.',
      run: async (h) => {
        await glide(h, [23, 86], 1200);
        await h.dwell(2300);
      },
    },
    {
      name: 'Zoom in, then nudge with the arrow keys',
      caption: 'Zoomed to 3 s, times are to the millisecond, and each arrow key moves the crosshair a pixel (Shift: ten).',
      run: async (h) => {
        await glide(h, [30, 60], 700);
        await h.page.mouse.down();
        await glide(h, [33, 60], 700);
        await h.page.mouse.up();
        await h.wait(400);
        await glide(h, [31, 76], 900);
        for (let i = 0; i < 12; i++) {
          await h.page.keyboard.press('Shift+ArrowRight');
          await h.dwell(90);
        }
        await h.wait(100);
        await h.dwell(1200);
      },
    },
    {
      name: 'Ahead of the live Run',
      caption: 'Double-click to see it all again. Where live hasn’t got to yet, the saved value shows alone.',
      run: async (h) => {
        await h.page.mouse.dblclick(pointer.x, pointer.y);
        await h.wait(300);
        await glide(h, [80, 100], 1000);
        await h.dwell(2000);
      },
    },
  ],
};
