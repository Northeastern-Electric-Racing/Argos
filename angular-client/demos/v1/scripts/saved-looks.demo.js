// covers: pages/graph-page/graph/ pages/graph-page/graph-page.component
// saved-looks: comparing a live Run with five saved ones on the real graph page (#1141), each saved graph with its own
// letter, line style and legend entry. No backend needed: fake-scylla.js answers for it, with synthetic laps.
const fake = require('./fake-scylla');

const RUNS = ['Baseline', 'Soft springs', 'Stiff springs', 'Low wing', 'New tires'];
/** The live Run: between the second and third saved ones, starting its lap as they are added. */
const live = { run: 1.6 };
const entry = (page, name) => page.locator('saved-legend').getByRole('button', { name });

/** Under the graph, where the mouse brings up no crosshair or tooltip. */
const OFF_PLOT = [720, 890];

/** The plot's box: the live chart's canvas, less its axes and legend. */
async function plot(page) {
  const box = await page.locator('graph canvas:not([data-layer])').boundingBox();
  return { x: (f) => box.x + 40 + f * (box.width - 80), y: (f) => box.y + 20 + f * (box.height - 90) };
}

module.exports = {
  title: 'Telling saved Runs apart',
  route: fake.ROUTE,
  viewport: { width: 1440, height: 900 },
  ready: async (h) => {
    await fake.install(h.page, live);
    await h.page.reload();
    await h.page.getByRole('button', { name: 'Add Saved Graphs' }).waitFor();
    // The sidebar has the topics picked already; without it the plot is wide enough to read small
    await h.page.getByRole('button', { name: 'Tog Sidebar' }).click();
    await h.page.mouse.move(...OFF_PLOT);
    await h.wait(3000);
  },
  steps: [
    {
      name: 'Add five saved Runs',
      caption: 'Five saved Runs under the live one. Color is still the topic; the letter and dashes say which Run.',
      run: async (h) => {
        await h.dwell(800);
        const add = h.page.getByRole('button', { name: 'Add Saved Graphs' });
        const files = RUNS.map((name, run) => fake.savedGraphFile(name, run, run === 3 ? 60_000 : undefined));
        const click = async () => {
          await h.click(add);
          live.startedAt = Date.now();
          await h.wait(150); // so that no point of the lap before it is left on the graph
        };
        await fake.addSavedGraphs(h.page, click, files);
        await h.park(...OFF_PLOT);
        await h.wait(1500);
        await h.dwell(4000);
      },
    },
    {
      name: 'Point at a Run to follow it',
      caption: 'The mouse on a legend entry fades the other Runs, so one can be followed through a crossing.',
      run: async (h) => {
        for (const name of ['Baseline', 'Stiff springs', 'New tires']) {
          await h.moveTo(entry(h.page, name));
          await h.dwell(1500);
        }
      },
    },
    {
      name: 'Hide the Runs in the way',
      caption: 'A click hides a Run, and the others keep their letters and dashes; the axis fits what is left.',
      run: async (h) => {
        for (const name of ['Soft springs', 'Stiff springs', 'Low wing']) {
          await h.click(entry(h.page, name));
          await h.dwell(300);
        }
        await h.park(...OFF_PLOT);
        await h.dwell(2500);
      },
    },
    {
      name: 'Zoom in on a corner',
      caption: 'All five back, and a drag zooms in as always; every line in view keeps a letter.',
      run: async (h) => {
        for (const name of ['Soft springs', 'Stiff springs', 'Low wing']) await h.click(entry(h.page, name));
        const at = await plot(h.page);
        await h.page.mouse.move(at.x(0.02), at.y(0.4), { steps: 10 });
        await h.page.mouse.down();
        await h.page.mouse.move(at.x(0.36), at.y(0.5), { steps: 25 });
        await h.page.mouse.up();
        await h.park(...OFF_PLOT);
        await h.dwell(3500);
      },
    },
    {
      name: 'Without color',
      caption: 'The same view with no color vision (emulated): the Runs still read, since none of this uses color.',
      run: async (h) => {
        const cdp = await h.page.context().newCDPSession(h.page);
        await cdp.send('Emulation.setEmulatedVisionDeficiency', { type: 'achromatopsia' });
        await h.wait(300);
        await h.dwell(3500);
      },
    },
  ],
};
