// covers: graph/saved-graph.utils graph-page/graph/graph.component graph-page/graph-page.component
// graph-save-file: save a Run's graph to a file and open it again (spike #860). Needs a Run with driver "Demo" at
// "Test Track" (20 minutes of BMS topics at 1 Hz). A box in the corner counts the run data queries this page sends
// the backend and shows the last file saved, so a viewer can see a reopened graph come from the file, not a query.
const fs = require('fs');
const os = require('os');
const path = require('path');

const files = fs.mkdtempSync(path.join(os.tmpdir(), 'graph-save-file-'));
const state = { queries: 0, saved: '-' };
let saved = {};

const showState = (page) =>
  page
    .evaluate(({ queries, saved }) => {
      let box = document.getElementById('demo-files');
      if (!box) {
        box = document.createElement('div');
        box.id = 'demo-files';
        box.style.cssText =
          'position:fixed;left:12px;bottom:12px;z-index:2147483647;pointer-events:none;padding:8px 12px;' +
          'border-radius:8px;background:rgba(0,0,0,.78);color:#fff;font:600 13px/1.5 ui-monospace,Menlo,monospace;';
        document.body.appendChild(box);
      }
      box.innerHTML = `run data queries to the backend: ${queries}<br>last file saved: ${saved}`;
    }, state)
    .catch(() => {});

/** Clicks a save button and keeps the file it downloads, under its extension, showing its name and size. */
const save = async (h, label, ext) => {
  const [download] = await Promise.all([
    h.page.waitForEvent('download'),
    h.click(h.page.getByRole('button', { name: label, exact: true })),
  ]);
  saved[ext] = path.join(files, download.suggestedFilename());
  await download.saveAs(saved[ext]);
  const kb = fs.statSync(saved[ext]).size / 1024;
  state.saved = `${download.suggestedFilename()} (${kb.toFixed(0)} KB)`;
  await showState(h.page);
};

/** Draws a stand-in for the browser's file picker, which headless Chromium never shows: the files saved so far. */
const showPicker = (page) =>
  page.evaluate(
    (rows) => {
      const card = document.createElement('div');
      card.id = 'demo-picker';
      card.style.cssText =
        'position:fixed;left:50%;top:40%;transform:translate(-50%,-50%);z-index:2147483646;width:520px;' +
        'border-radius:12px;background:#2b2b2e;color:#eee;box-shadow:0 12px 40px rgba(0,0,0,.6);' +
        'border:1px solid #555;font:14px/1.4 system-ui,sans-serif;overflow:hidden;';
      card.innerHTML =
        '<div style="padding:12px 16px;font-weight:700;font-size:16px;border-bottom:1px solid #444">Open</div>' +
        '<div style="padding:8px 16px 4px;color:#aaa;font-size:12px">Downloads</div>' +
        rows
          .map(
            ({ name, kb }) =>
              `<div data-file="${name}" style="display:flex;gap:12px;align-items:center;padding:10px 16px;cursor:default">` +
              '<span style="width:14px;height:18px;border:2px solid #bbb;border-radius:2px;flex:none"></span>' +
              `<span style="flex:1">${name}</span><span style="color:#aaa">${kb} KB</span></div>`
          )
          .join('') +
        '<div style="height:8px"></div>';
      card.addEventListener('mousedown', (e) => {
        const row = e.target.closest('[data-file]');
        if (row) row.style.background = '#2f6fdb';
      });
      document.body.appendChild(card);
    },
    Object.values(saved).map((file) => ({
      name: path.basename(file),
      kb: (fs.statSync(file).size / 1024).toFixed(0),
    }))
  );

/** Opens a saved file with Open Graph: picks it in the stand-in picker, hands it to the page's file chooser,
 * and waits for the source the page shows. */
const open = async (h, file, source) => {
  const [chooser] = await Promise.all([
    h.page.waitForEvent('filechooser'),
    h.click(h.page.getByRole('button', { name: 'Open Graph', exact: true })),
  ]);
  await showPicker(h.page);
  await h.dwell(1200);
  await h.click(h.page.locator(`#demo-picker [data-file="${path.basename(file)}"]`));
  await h.dwell(500);
  await h.page.evaluate(() => document.getElementById('demo-picker')?.remove());
  await chooser.setFiles(file);
  await h.page.getByText(`Saved: ${source}`).waitFor({ timeout: 10000 });
};

const tree = (h) => h.page.getByRole('tree');
const node = (h, name) => tree(h).getByRole('treeitem', { name, exact: true });
/** A leaf under a parent row: its name is its label then its latest value ("0 47.9C"). */
const leaf = (h, parent, label) =>
  node(h, parent).locator('xpath=following-sibling::*[1]').getByRole('treeitem', { name: new RegExp(`^${label} `) });

module.exports = {
  title: 'Save a graph to a file and open it again',
  route: '/graph',
  viewport: { width: 1440, height: 900 },
  ready: async (h) => {
    await h.page.getByText('Real Time', { exact: true }).waitFor({ timeout: 30000 });
    h.page.on('request', (req) => {
      if (/:8000\/data\//.test(req.url())) {
        state.queries++;
        showState(h.page);
      }
    });
    await showState(h.page);
  },
  steps: [
    {
      name: 'Graph page',
      caption: 'The graph page in real time. The box in the corner counts the run data queries it sends the backend.',
      run: async (h) => {
        await h.dwell(2500);
      },
    },
    {
      name: 'Select the demo Run',
      caption: 'Select Run, then the Run driven by Demo at Test Track: 20 minutes of BMS data.',
      run: async (h) => {
        await h.click(h.page.getByRole('button', { name: 'Select Run', exact: true }));
        const runs = h.page.getByRole('region', { name: 'Runs' });
        const slide = runs.getByRole('group');
        await h.click(runs.getByRole('button', { name: 'Stop automatic slide show' }));
        for (let i = 0; i < 10 && !(await slide.getByText('Test Track').count()); i++) {
          await h.click(runs.getByRole('button', { name: 'Next run' }));
          await h.wait(400); // the slide moves
        }
        await slide.getByText('Demo', { exact: true }).waitFor({ timeout: 2000 });
        await h.dwell(800);
        await h.click(slide.getByRole('button', { name: 'Select this Run' }));
        await runs.waitFor({ state: 'detached', timeout: 5000 });
        await h.page.getByRole('button', { name: 'Realtime', exact: true }).waitFor({ timeout: 10000 });
      },
    },
    {
      name: 'Pick topics',
      caption: "Pick three of the Run's topics: two segment temperatures and the average cell voltage.",
      run: async (h) => {
        await h.click(node(h, 'BMS'));
        await h.click(node(h, 'Segment_Temp'));
        await h.click(leaf(h, 'Segment_Temp', '0'));
        await h.click(leaf(h, 'Segment_Temp', '1'));
        await h.click(node(h, 'Cells'));
        await h.click(leaf(h, 'Cells', 'Volts_Avg_Value'));
        await h.page.waitForFunction(() => document.querySelectorAll('canvas').length > 0);
        await h.wait(2500); // the three series load and draw
        await h.dwell(1500);
      },
    },
    {
      name: 'Multiple Y axes',
      caption: 'Give each topic its own Y axis: a view setting the saved file should bring back.',
      run: async (h) => {
        await h.click(h.page.getByRole('button', { name: 'Tog Mult Yaxis', exact: true }));
        await h.wait(800);
        await h.dwell(2000);
      },
    },
    {
      name: 'Save Graph',
      caption:
        'Save Graph downloads a JSON file: every point at full resolution, plus the view. ' +
        'Exact, but about 7 MiB for a typical 10-topic Run.',
      run: async (h) => {
        await save(h, 'Save Graph', 'json');
        await h.dwell(3500);
      },
    },
    {
      name: 'Graph gone',
      caption: 'Back to real time with a single Y axis: the Run and its view are gone from the page.',
      run: async (h) => {
        await h.click(h.page.getByRole('button', { name: 'Realtime', exact: true }));
        await h.page.getByText('Real Time', { exact: true }).waitFor({ timeout: 10000 });
        await h.click(h.page.getByRole('button', { name: 'Tog Mult Yaxis', exact: true }));
        await h.wait(2500); // a few live points come in
        await h.dwell(2000);
      },
    },
    {
      name: 'Open Graph',
      caption:
        "Open Graph, then pick the saved .json file: the Run's graph comes back with its three Y axes, " +
        'drawn from the file. The query count does not move.',
      run: async (h) => {
        await open(h, saved.json, 'Run #');
        await h.wait(1500); // the series draw
        await h.park(700, 30); // off the chart, so no tooltip
        await h.dwell(4500);
      },
    },
    {
      name: 'Its topics are selected',
      caption:
        "The sidebar (and the URL) now hold the file's topics. Deselect one and its line leaves the graph; " +
        'the rest stay, still drawn from the file, and the query count does not move.',
      run: async (h) => {
        await h.click(h.page.getByRole('switch', { name: 'Show only selected topics' }));
        await h.dwell(1500);
        await h.click(tree(h).getByRole('treeitem', { name: /^BMS\/Segment_Temp\/1( |$)/ }));
        await h.wait(1000); // the chart redraws
        await h.park(700, 30);
        await h.dwell(2500);
      },
    },
    {
      name: 'Save CSV',
      caption:
        'Save CSV still exports a table that opens in a spreadsheet, one row per timestamp. ' +
        "At high rates (100 Hz) that passes Excel's row limit.",
      run: async (h) => {
        await save(h, 'Save CSV', 'csv');
        await h.dwell(3500);
      },
    },
    {
      name: 'Open the CSV',
      caption:
        'Open Graph, then pick that .csv: it opens too, but a plain CSV has no view, ' +
        'so the graph comes back on one Y axis. ' +
        'Verdict: JSON for Save Graph, Save CSV kept as the export.',
      run: async (h) => {
        await open(h, saved.csv, path.basename(saved.csv));
        await h.wait(1500); // the series draw
        await h.park(700, 30); // off the chart, so no tooltip
        await h.dwell(5000);
      },
    },
  ],
};
