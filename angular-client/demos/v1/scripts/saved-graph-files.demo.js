// covers: pages/graph-page/saved-graphs/
// saved-graph-files: save a Run to a packed file, open five saved Runs over it, zoom in to their saved points, and
// switch topics (spike #1137). Synthetic Runs with a mocked scylla-server, so no backend is needed.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SAVED_RUNS = [1, 2, 3, 4, 5];
const RUN = 6;
const TOPIC = 'VCU/CarState/speed';
const megabytes = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;

/** The files made in ready: each saved Run's, and how large the same graphs are as #861's JSON. */
let files = [];
let jsonBytes = 0;
let runJsonBytes = 0;

/** A note in the corner, for what happens outside the page: the files. */
const note = (page, text) =>
  page.evaluate((content) => {
    let box = document.getElementById('demo-note');
    if (!box) {
      box = document.createElement('div');
      box.id = 'demo-note';
      box.style.cssText =
        'position:fixed;left:16px;bottom:16px;z-index:2147483647;pointer-events:none;padding:10px 14px;max-width:360px;' +
        'border-radius:8px;background:rgba(0,0,0,.85);border:1px solid #555;color:#fff;font:600 14px/1.5 Roboto,sans-serif;';
      document.body.appendChild(box);
    }
    box.textContent = content;
    box.style.display = content ? '' : 'none';
  }, text);

/** A stand-in for the browser's Open picker, which headless Chromium never draws: the files, picked, and Open. */
const showPicker = (page, names, sizes) =>
  page.evaluate(
    ({ names, sizes }) => {
      const card = document.createElement('div');
      card.id = 'demo-picker';
      card.setAttribute('popover', 'manual');
      card.style.cssText =
        'inset:auto;left:50%;top:50%;transform:translate(-50%,-50%);margin:0;width:420px;padding:0;border:1px solid #555;' +
        'border-radius:10px;background:#f4f4f5;color:#18181b;box-shadow:0 20px 50px rgba(0,0,0,.6);' +
        'font:14px/1.4 Roboto,sans-serif;overflow:hidden;';
      const row = (name, size) =>
        `<div style="margin:2px 8px;padding:6px 10px;border-radius:6px;display:flex;justify-content:space-between;` +
        `background:#2563eb;color:#fff"><span>${name}</span><span>${size}</span></div>`;
      card.innerHTML =
        '<div style="padding:10px 14px;font-weight:600;border-bottom:1px solid #d4d4d8;background:#e4e4e7">Open</div>' +
        `<div style="padding:8px 0">${names.map((name, i) => row(name, sizes[i])).join('')}</div>` +
        '<div style="display:flex;justify-content:flex-end;padding:10px 14px;border-top:1px solid #d4d4d8">' +
        '<button type="button" id="demo-picker-open" style="padding:5px 18px;border-radius:6px;border:0;' +
        'background:#2563eb;color:#fff;font-weight:600">Open</button></div>';
      document.body.appendChild(card);
      card.showPopover();
    },
    { names, sizes }
  );

const button = (h, name) => h.page.getByRole('button', { name, exact: true });
const liveCanvas = (h) => h.page.locator('graph canvas:not([data-layer])');

/** Zooms by a mouse drag between two fractions of the canvas's width. */
async function zoomTo(h, from, to) {
  const box = await liveCanvas(h).boundingBox();
  await h.drag(liveCanvas(h), box.x + box.width * to, box.y + box.height / 2);
}

module.exports = {
  title: 'Saved graphs in a compact binary file',
  route: '/graph',
  viewport: { width: 1440, height: 900 },
  ready: async (h) => {
    const { page } = h;
    const origin = new URL(page.url()).origin;
    const bench = await import('../../../bench/saved-graph-files.mjs');
    const run = bench.syntheticRun(RUN);
    runJsonBytes = bench.jsonFile(
      RUN,
      run.filter(({ topic }) => topic === TOPIC)
    ).length;
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'saved-graph-demo-'));
    jsonBytes = 0;
    files = [];
    for (const saved of SAVED_RUNS) {
      const lines = bench.syntheticRun(saved);
      const file = path.join(folder, `Run ${saved}.argosgraph`);
      fs.writeFileSync(file, await bench.packedFile(saved, lines));
      jsonBytes += bench.jsonFile(saved, lines).length;
      files.push(file);
    }
    await bench.mockScylla(page.context(), origin, new Map([[RUN, run]]));
    await page.goto(`${origin}/graph?topics=${TOPIC}`);
    await button(h, 'Select Run').click();
    await button(h, 'Select this Run').click();
    await page.waitForFunction(() => document.querySelector('graph canvas')?.width > 0);
    await page.locator('graph').getByRole('button', { name: 'Save Graph' }).and(page.locator(':enabled')).waitFor();
    await h.wait(1000);
  },
  steps: [
    {
      name: 'Save a Run',
      caption: "A 20-minute Run on the graph page. Save Graph downloads every point of it, as scylla-server sent it, in a file a fraction of the JSON's size.",
      run: async (h) => {
        await h.dwell(800);
        const download = h.page.waitForEvent('download');
        await h.click(button(h, 'Save Graph'));
        const saved = await (await download).path();
        await note(h.page, `Saved to a ${megabytes(fs.statSync(saved).size)} file (${megabytes(runJsonBytes)} as JSON)`);
        await h.dwell(2500);
      },
    },
    {
      name: 'Open five saved Runs',
      caption: 'Five saved Runs of ten topics open over it at once, their starts lined up and each in its own color.',
      run: async (h) => {
        const chooser = h.page.waitForEvent('filechooser');
        await h.click(button(h, 'Open Saved'));
        await showPicker(
          h.page,
          files.map((file) => path.basename(file)),
          files.map((file) => megabytes(fs.statSync(file).size))
        );
        await h.dwell(1500);
        await h.moveTo(h.page.locator('#demo-picker-open'));
        await h.dwell(300);
        await h.page.evaluate(() => document.getElementById('demo-picker').remove());
        await (await chooser).setFiles(files);
        await button(h, `Close Run ${SAVED_RUNS.length}`).waitFor();
        const bytes = files.reduce((sum, file) => sum + fs.statSync(file).size, 0);
        await note(h.page, `6M saved points from ${megabytes(bytes)} of files (${megabytes(jsonBytes)} as JSON)`);
        await h.dwell(2200);
      },
    },
    {
      name: 'Zoom in to compare',
      caption: 'Dragging zooms the live and saved lines together: the same laps, Run against Run.',
      run: async (h) => {
        await note(h.page, '');
        await zoomTo(h, 0.5, 0.56);
        await h.wait(300);
        await h.dwell(1800);
      },
    },
    {
      name: 'Down to every saved point',
      caption: 'Zoomed all the way in, each dot is one saved point, exactly as it was saved.',
      run: async (h) => {
        for (let i = 0; i < 2; i++) {
          await zoomTo(h, 0.5, 0.6);
          await h.wait(300);
          await h.dwell(300);
        }
        await h.park(1100, 880);
        await h.dwell(2000);
      },
    },
    {
      name: 'Compare another topic',
      caption: 'Back to the whole Run, on the pack voltage of the saved Runs alone; one is hidden and another closed.',
      run: async (h) => {
        const box = await liveCanvas(h).boundingBox();
        await h.page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
        await h.wait(300);
        await h.dwell(500);
        await h.click(button(h, 'Pack/Voltage'));
        await h.click(button(h, 'CarState/speed'));
        // The legend's one item: hides the Run underneath, so the axis fits the saved voltages
        await h.click(liveCanvas(h), { dy: box.height / 2 - 12 });
        await h.dwell(1000);
        await h.click(button(h, 'Run 2'));
        await h.click(button(h, 'Close Run 4'));
        await h.park(1100, 880);
        await h.dwell(1600);
      },
    },
  ],
};
