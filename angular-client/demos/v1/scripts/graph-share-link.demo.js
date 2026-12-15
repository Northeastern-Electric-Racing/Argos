// covers: utils/graph-link pages/graph-page/graph-page.component pages/graph-page/graph/graph.component
// graph-share-link: Copy Link puts a graph's data in a link, and opening that link redraws the graph from the link
// alone (spike #859). The box in the corner counts the page's queries for stored data since it loaded, and shows
// the link last copied. Needs a Run with driver "Demo" at "Test Track" and its temperature topics.

/** Runs in the page before the app: the corner box, counting /data/ requests since load and showing the copied link. */
function counter() {
  let queries = 0;
  new PerformanceObserver((list) => {
    queries += list.getEntries().filter((e) => /\/data\//.test(e.name)).length;
  }).observe({ type: 'resource', buffered: true });
  setInterval(() => {
    let box = document.getElementById('demo-counter');
    if (!box && document.body) {
      box = document.createElement('div');
      box.id = 'demo-counter';
      box.style.cssText =
        'position:fixed;left:12px;bottom:12px;z-index:2147483647;pointer-events:none;padding:8px 12px;max-width:360px;' +
        'border-radius:8px;background:rgba(0,0,0,.92);color:#fff;font:600 13px/1.5 ui-monospace,Menlo,monospace;';
      document.body.appendChild(box);
    }
    if (!box) return;
    const link = sessionStorage.getItem('demo.link');
    box.innerHTML =
      `data queries since page load: ${queries}` +
      (link ? `<br>copied link, ${link.length.toLocaleString()} characters:<br>${link.slice(0, 36)}…` : '');
  }, 250);
}

const button = (h, name) => h.page.getByRole('button', { name, exact: true });
const treeItem = (h, name) => h.page.getByRole('tree').getByRole('treeitem', { name }).first();

module.exports = {
  title: 'Graph share link',
  route: '/graph',
  viewport: { width: 1440, height: 900 },
  ready: async (h) => {
    const { origin } = new URL(h.page.url());
    await h.page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    await h.page.addInitScript(counter);
    await h.page.reload();
    await h.page.getByText('Real Time', { exact: true }).waitFor({ timeout: 30000 });
    await h.page.locator('#demo-counter').waitFor();
  },
  steps: [
    {
      name: 'Graph page',
      caption: 'The graph page, live. The box in the corner counts queries for stored data since the page loaded.',
      run: async (h) => {
        await h.dwell(2500);
      },
    },
    {
      name: 'Select the demo Run',
      caption: 'Select Run, then the 20-minute Run driven by "Demo" at Test Track.',
      run: async (h) => {
        await h.click(button(h, 'Select Run'));
        const runs = h.page.getByRole('region', { name: 'Runs' });
        const slide = runs.getByRole('group');
        await h.click(runs.getByRole('button', { name: 'Stop automatic slide show' }));
        const total = Number((await slide.getAttribute('aria-label')).split(' of ')[1]);
        const isDemo = async () => /Demo[\s\S]*Test Track/.test(await slide.innerText());
        for (let i = 0; i < total && !(await isDemo()); i++) {
          const at = Number((await slide.getAttribute('aria-label')).split(' of ')[0]);
          await h.click(runs.getByRole('button', { name: 'Next run' }));
          await runs.locator(`[aria-label="${(at % total) + 1} of ${total}"]`).waitFor({ timeout: 2000 });
        }
        if (!(await isDemo())) throw new Error('no Run by "Demo" at Test Track');
        await h.dwell(1500);
        await h.click(slide.getByRole('button', { name: 'Select this Run' }));
        await runs.waitFor({ state: 'detached' });
        await button(h, 'Realtime').waitFor(); // shown once the page is in the Run
        await h.dwell(800);
      },
    },
    {
      name: 'Pick topics',
      caption: "Three of the Run's temperature topics, queried from the Run's stored data.",
      run: async (h) => {
        await h.click(treeItem(h, 'BMS'));
        await h.click(treeItem(h, 'Segment_Temp'));
        await h.click(treeItem(h, /^0 /));
        await h.click(treeItem(h, /^1 /));
        await h.click(treeItem(h, 'Cells'));
        await h.click(treeItem(h, /^Temp_Avg_Value /));
        await h.page.waitForURL(/Temp_Avg_Value/);
        await button(h, 'Copy Link').and(h.page.locator(':enabled')).waitFor();
        await h.wait(1500); // the lines draw
        await h.park(600, 130); // off the chart, so no tooltip
        await h.dwell(2500);
      },
    },
    {
      name: 'Copy Link',
      caption:
        "Copy Link puts the lines shown into a link (compressed, after the #). This Run's link fits at full detail; " +
        'longer ones are cut to fewer points per line, and the toast says so.',
      run: async (h) => {
        await h.click(button(h, 'Copy Link'));
        await h.page.getByText('Link copied', { exact: true }).waitFor();
        const link = await h.page.evaluate(() => navigator.clipboard.readText());
        if (!link.includes('#graph=')) throw new Error(`clipboard holds no graph link: ${link.slice(0, 60)}`);
        await h.page.evaluate((link) => sessionStorage.setItem('demo.link', link), link);
        await h.park(600, 130); // off the chart, so no tooltip
        await h.dwell(4000);
      },
    },
    {
      name: 'Open the link',
      caption:
        'Opening the link in the same tab redraws the graph as "Saved: Run #4" from the link alone: no data queries.',
      run: async (h) => {
        const link = await h.page.evaluate(() => sessionStorage.getItem('demo.link'));
        await h.page.goto(link);
        await h.page.getByText(/Saved: /).first().waitFor({ timeout: 15000 });
        await button(h, 'Copy Link').and(h.page.locator(':enabled')).waitFor();
        await h.wait(1500); // the lines draw
        await h.dwell(4000);
      },
    },
    {
      name: 'Its topics are selected',
      caption:
        "The sidebar (and the URL) now hold the link's topics. Deselect one and its line leaves the graph; the rest " +
        'stay, still drawn from the link.',
      run: async (h) => {
        await h.page.waitForURL((url) => !url.hash && url.search.includes('Temp_Avg_Value'));
        await h.click(h.page.getByRole('switch', { name: 'Show only selected topics' }));
        await h.dwell(1500);
        await h.click(treeItem(h, /^BMS\/Cells\/Temp_Avg_Value /));
        await h.page.waitForURL((url) => !url.search.includes('Temp_Avg_Value'));
        await h.wait(1000); // the chart redraws
        await h.park(600, 130); // off the chart, so no tooltip
        await h.dwell(2500);
      },
    },
    {
      name: 'Zoom in',
      caption:
        'The saved graph zooms like any other. The spike found a 20-minute, 10-topic Run is ~156k characters at full ' +
        "detail, over Slack's 40k cutoff; it fits once cut to ~640 points per line.",
      run: async (h) => {
        const chart = h.page.getByRole('img', { name: /^Telemetry graph/ });
        const box = await chart.boundingBox();
        await h.moveTo(chart, { dx: -box.width * 0.15 });
        await h.page.mouse.down();
        await h.page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2, { steps: 30 });
        await h.page.mouse.up();
        await button(h, 'Reset Zoom').and(h.page.locator(':enabled')).waitFor();
        await h.park(1000, 120);
        await h.dwell(5000);
      },
    },
  ],
};
