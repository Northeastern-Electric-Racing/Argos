// covers: saved-graphs-dialog/ utils/saved-graph api/saved-graph pages/graph-page/graph-page.component
// saved-graphs: save the graph on screen to scylla-server, reopen it from its saved data, export it as a file,
// delete it, and upload the file back (spike #861). Needs scylla-server with ARGOS_DATABASE_URL set (saved graphs
// live in argos-db) and a Run with driver "Demo" at "Test Track" holding BMS Segment_Temp and Cells data.
const NAME = 'Segment temps (demo)';

/** The saved graphs on the page's scylla-server, through its API */
const api = async (page, path, method = 'GET') => {
  const base = await page.evaluate(() => window.__env.BACKEND_URL);
  return page.request.fetch(`${base}${path}`, { method });
};

/** A note in the corner naming the exported file, since a download leaves nothing on the page */
const showFile = (page, text) =>
  page.evaluate((text) => {
    let box = document.getElementById('demo-file');
    if (!box) {
      box = document.createElement('div');
      box.id = 'demo-file';
      box.style.cssText =
        'position:fixed;left:12px;bottom:12px;z-index:2147483647;pointer-events:none;padding:8px 12px;' +
        'border-radius:8px;background:rgba(0,0,0,.78);color:#fff;font:600 13px/1.5 ui-monospace,Menlo,monospace;';
      document.body.appendChild(box);
    }
    box.textContent = text;
  }, text);

const dialog = (h) => h.page.locator('saved-graphs-dialog');
const row = (h) => dialog(h).locator('tbody tr', { hasText: NAME });
const openDialog = async (h) => {
  await h.click(h.page.getByRole('button', { name: 'Saved Graphs' }));
  await dialog(h).waitFor();
};
const topic = (h, name) => h.click(h.page.getByRole('tree').getByRole('treeitem', { name }).first());

let exported; // the exported file, as a file chooser takes it

module.exports = {
  title: 'Saved graphs through scylla-server',
  route: '/graph',
  viewport: { width: 1440, height: 900 },
  ready: async (h) => {
    await h.page.getByRole('tree').waitFor({ timeout: 30000 });
    // Rerunnable: drop this demo's graphs left by an earlier run
    const graphs = await (await api(h.page, '/graphs')).json();
    for (const g of graphs.filter((g) => g.name === NAME)) await api(h.page, `/graphs/delete/${g.id}`, 'POST');
  },
  steps: [
    {
      name: 'Select the demo Run',
      caption: 'On the graph page, pick the Run driven by "Demo" at Test Track (20 minutes of BMS data).',
      run: async (h) => {
        await h.click(h.page.getByRole('button', { name: 'Select Run' }));
        const runs = h.page.getByRole('region', { name: 'Runs' });
        const slide = runs.getByRole('group');
        await h.click(runs.getByRole('button', { name: 'Stop automatic slide show' }));
        const total = Number((await slide.getAttribute('aria-label')).split(' of ')[1]);
        for (let i = 0; i < total && !(await slide.getByText('Test Track').count()); i++) {
          const at = await slide.getAttribute('aria-label');
          await h.click(runs.getByRole('button', { name: 'Next run' }));
          await runs.locator(`[role=group]:not([aria-label="${at}"])`).waitFor({ timeout: 2000 });
        }
        await slide.getByText('Test Track').waitFor({ timeout: 2000 });
        await h.dwell(1000);
        await h.click(runs.getByRole('button', { name: 'Select this Run' }));
        await h.dwell(800);
      },
    },
    {
      name: 'Pick topics',
      caption: "Graph three of the Run's temperatures: Segment_Temp 0 and 1, and the cells' average.",
      run: async (h) => {
        await topic(h, 'BMS');
        await topic(h, 'Segment_Temp');
        await topic(h, /^0 /);
        await topic(h, /^1 /);
        await topic(h, 'Cells');
        await topic(h, /^Temp_Avg_Value/);
        await h.page.locator('graph canvas').first().waitFor();
        await h.wait(2500); // the Run's values load and draw
        await h.park(800, 120);
        await h.dwell(2000);
      },
    },
    {
      name: 'Save it',
      caption:
        'Saved Graphs saves the graph on screen, its data and not just the Run id, to scylla-server, which keeps it in argos-db.',
      run: async (h) => {
        await openDialog(h);
        await h.click(dialog(h).getByLabel('Save the graph on screen'));
        await h.type(NAME);
        await h.click(dialog(h).getByRole('button', { name: 'Save', exact: true }));
        await row(h).waitFor();
        await h.dwell(2500);
      },
    },
    {
      name: 'Shared and kept',
      caption:
        'The list is the server\'s, so everyone using this scylla-server sees it; argos-db outlasts a car database wipe (ADR 0008), and the spike saw a saved graph come back byte-for-byte after a real "down -v".',
      run: async (h) => {
        await h.moveTo(row(h).locator('td').first());
        await h.dwell(4000);
      },
    },
    {
      name: 'Clear the graph',
      caption: 'Close the dialog and clear the graph.',
      run: async (h) => {
        await h.click(dialog(h).getByRole('button', { name: 'Close', exact: true }).last());
        await dialog(h).waitFor({ state: 'detached' });
        await h.click(h.page.getByRole('button', { name: 'Clear Graph' }));
        await h.park(800, 120);
        await h.dwell(2000);
      },
    },
    {
      name: 'Reopen it',
      caption: 'Open brings it back, drawn from the saved data alone: no query against the Run.',
      run: async (h) => {
        await openDialog(h);
        await h.click(row(h).getByRole('button', { name: 'Open' }));
        await dialog(h).waitFor({ state: 'detached' });
        await h.page.getByText(`Saved: ${NAME}`).first().waitFor();
        await h.wait(1500); // the saved values draw
        await h.park(800, 120);
        await h.dwell(3000);
      },
    },
    {
      name: 'Export it',
      caption:
        "Export downloads it as a JSON file to keep or share. A whole Run's graph comes to about 1 MB; time-range graphs aren't downsampled, so a million points is about 22 MB, under the 64 MB upload limit.",
      run: async (h) => {
        await openDialog(h);
        const download = h.page.waitForEvent('download');
        await h.click(row(h).getByRole('button', { name: 'Export' }));
        const file = await download;
        const buffer = require('fs').readFileSync(await file.path());
        exported = { name: file.suggestedFilename(), mimeType: 'application/json', buffer };
        await showFile(h.page, `Downloaded: ${exported.name} (${(buffer.length / 1024).toFixed(0)} KB)`);
        await h.dwell(4500);
      },
    },
    {
      name: 'Delete it',
      caption: 'Delete removes it for everyone on this server, after a confirmation that says so.',
      run: async (h) => {
        await h.click(row(h).getByRole('button', { name: 'Delete' }));
        const confirm = h.page.getByRole('alertdialog');
        await confirm.waitFor();
        await h.dwell(2000);
        await h.click(confirm.getByRole('button', { name: 'Delete' }));
        await row(h).waitFor({ state: 'detached' });
        await h.dwell(2000);
      },
    },
    {
      name: 'Upload the file',
      caption: 'Upload JSON takes the exported file back as a new saved graph, listed again.',
      run: async (h) => {
        const chooser = h.page.waitForEvent('filechooser');
        await h.click(dialog(h).getByRole('button', { name: 'Upload JSON' }));
        await (await chooser).setFiles(exported);
        await row(h).waitFor();
        await h.moveTo(row(h).locator('td').first());
        await h.dwell(2500);
      },
    },
    {
      name: 'Open the upload',
      caption:
        'Opened, it draws the same graph. Open questions: saving from real time, who may delete, and one file format with #860.',
      run: async (h) => {
        await h.click(row(h).getByRole('button', { name: 'Open' }));
        await dialog(h).waitFor({ state: 'detached' });
        await h.page.getByText(`Saved: ${NAME}`).first().waitFor();
        await h.wait(1500); // the saved values draw
        await h.park(800, 120);
        await h.dwell(4000);
      },
    },
  ],
};
