// covers: pages/graph-page/saved-graphs/
// saved-graphs: five saved Runs compared on the graph page (#1138), on synthetic Runs. No backend needed: the page's
// REST calls are answered in the page, and its socket is closed. Before the first step it saves the five Runs the way
// a user would, 1.2M points each (ten topics at 100 Hz for 20 minutes).
const RUNS = [
  { id: 41, driverName: 'Alex', notes: 'Baseline' },
  { id: 42, driverName: 'Alex', notes: 'Softer dampers' },
  { id: 43, driverName: 'Sam', notes: 'Baseline' },
  { id: 44, driverName: 'Sam', notes: 'Softer dampers' },
  { id: 45, driverName: 'Sam', notes: 'More regen' },
];
const nameOf = ({ id, driverName, notes }) => `Run ${id} ${driverName}, ${notes.toLowerCase()}`;

/** In the page, before the app: answers its REST calls with the Runs' data. */
function fakeServer(runs) {
  const topics = [
    ['VCU/CarState/speed', 'm/s', 1],
    ['BMS/Pack/Voltage', 'V', 2],
    ['BMS/Pack/Current', 'A', 1],
    ['BMS/Status/Temp_Average', 'C', 2],
    ['DTI/Temps/Motor_Temp', 'C', 1],
    ['DTI/Power/ERPM', 'rpm', 0],
    ['VCU/Pedals/Accel', '%', 1],
    ['VCU/Pedals/Brake', '%', 1],
    ['TPU/IMU/Accel_X', 'g', 4],
    ['TPU/IMU/Accel_Y', 'g', 4],
  ];
  const HZ = 100;
  const SAMPLES = 20 * 60 * HZ;
  const LAP_S = 62;
  const start = (run) => new Date(2026, 9, 3 + 7 * (run - 41), 13, 10 + run).getTime();

  /** One topic of a Run: laps of the same corners, each Run at its own pace, with sensor noise. */
  const values = (run, topic, decimals) => {
    let seed = run * 100 + topic + 1;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const pace = 1 + 0.012 * (run - 43);
    const at = start(run);
    const scale = 10 ** decimals;
    return Array.from({ length: SAMPLES }, (_, k) => {
      const s = k / HZ;
      const lap = ((s * pace) / LAP_S) * 2 * Math.PI;
      const corners = 0.5 + 0.28 * Math.sin(3 * lap) + 0.16 * Math.sin(5 * lap + 1) + 0.06 * Math.sin(11 * lap);
      const speed = Math.min(1, s / 6) * (6 + 20 * corners * pace);
      const noise = random() - 0.5;
      const bump = random() < 0.0015 ? 3 * random() : 0;
      const value = [
        speed + 0.7 * noise + bump,
        520 - 0.03 * s - 24 * corners + 1.5 * noise,
        20 + 160 * corners + 12 * noise,
        28 + 0.011 * s * pace + 0.2 * noise,
        35 + 40 * (1 - Math.exp(-s / 500)) + noise,
        speed * 420 + 60 * noise,
        100 * corners + 2 * noise,
        Math.max(0, 40 - 90 * corners) + noise,
        0.8 * Math.cos(3 * lap) + 0.3 * noise,
        1.1 * Math.sin(5 * lap) + 0.3 * noise,
      ][topic];
      return { time: at + k * (1000 / HZ), values: [Math.round(value * scale) / scale] };
    });
  };

  const real = window.fetch;
  window.fetch = async (url, init) => {
    const { origin, pathname } = new URL(url, location.href);
    if (origin === location.origin) return real(url, init);
    const answer = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => '' });
    if (pathname === '/datatypes') return answer(topics.map(([name, unit]) => ({ name, unit })));
    if (pathname === '/runs') return answer(runs.map((run) => ({ ...run, locationName: 'Lot K', time: start(run.id) })));
    const [, topic, run] = pathname.match(/^\/data\/([^/]+)\/(\d+)$/) ?? [];
    const i = topics.findIndex(([name]) => name === decodeURIComponent(topic ?? ''));
    return answer(i < 0 ? [] : values(+run, i, topics[i][2]));
  };
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
const plot = (page) => page.locator('graph canvas:not([data-layer])');
const detail = (page) => page.locator('[data-detail]');

/** Selects a Run in the page's Run picker, stopping its slide show so that it stays on the Run. */
async function pickRun(page, id) {
  await button(page, 'Select Run').click();
  const dialog = page.getByRole('dialog');
  await button(dialog, 'Stop automatic slide show').click();
  await button(dialog, `Show run ${id}`).click();
  await button(dialog, 'Select this Run').click();
}

/** Drags across part of the plot, given as fractions of its width, to zoom into it. */
async function zoomTo(h, from, to) {
  const box = await plot(h.page).boundingBox();
  const y = box.y + box.height * 0.45;
  await h.page.mouse.move(box.x + box.width * from, y, { steps: 12 });
  await h.dwell(200);
  await h.page.mouse.down();
  await h.page.mouse.move(box.x + box.width * to, y, { steps: 25 });
  await h.page.mouse.up();
  await h.wait(400);
}

module.exports = {
  title: 'Comparing five saved Runs',
  route: '/graph',
  viewport: { width: 1440, height: 900 },
  ready: async ({ page }) => {
    await page.context().routeWebSocket(/\/socket\.io\//, (ws) => ws.close());
    await page.context().route(/\/socket\.io\//, (route) => route.abort());
    await page.addInitScript(fakeServer, RUNS);
    // Every topic, to save whole Runs; then only speed, to compare them on
    const topics = 'VCU/CarState/speed,BMS/Pack/Voltage,BMS/Pack/Current,BMS/Status/Temp_Average,DTI/Temps/Motor_Temp,' +
      'DTI/Power/ERPM,VCU/Pedals/Accel,VCU/Pedals/Brake,TPU/IMU/Accel_X,TPU/IMU/Accel_Y';
    await page.goto(`${new URL(page.url()).origin}/graph?topics=${topics}`);
    for (const run of RUNS) {
      await pickRun(page, run.id);
      await page.getByText(`Run #${run.id}`, { exact: true }).waitFor();
      await button(page, 'Saved Graphs').click();
      // The field takes its first value a moment after it shows, which would undo a faster fill
      await page.waitForTimeout(300);
      await page.getByLabel('Save the graph on screen').fill(nameOf(run));
      await button(page, 'Save').click();
      await page.getByRole('cell', { name: nameOf(run), exact: true }).waitFor({ timeout: 60_000 });
      await button(page, 'Close').last().click();
    }
    await page.goto(`${new URL(page.url()).origin}/graph?topics=VCU/CarState/speed`);
    await button(page, 'Saved Graphs').waitFor();
  },
  steps: [
    {
      name: 'Five saved Runs',
      caption: 'Five Runs saved from the graph page, 1.2M points each, stored with thinned copies.',
      run: async (h) => {
        await h.dwell(700);
        await h.click(button(h.page, 'Saved Graphs'));
        await h.page.getByRole('cell', { name: nameOf(RUNS[0]), exact: true }).waitFor();
        await h.dwell(1800);
      },
    },
    {
      name: 'Open all five',
      caption: 'Each opens at once: only its header and the detail this zoom needs are read.',
      run: async (h) => {
        for (const run of RUNS) await h.click(button(h.page, `Open ${nameOf(run)}`));
        await h.dwell(700);
        await h.click(button(h.page, 'Close').last());
        await h.dwell(2500);
      },
    },
    {
      name: 'Zoom to a lap',
      caption: 'Starts line up, so the same corner compares across Runs. A finer copy loads for the zoom.',
      run: async (h) => {
        await zoomTo(h, 0.3, 0.42);
        await h.dwell(2200);
      },
    },
    {
      name: 'Zoom to every point',
      caption: 'Zoomed all the way in, every saved point is there, as saved.',
      run: async (h) => {
        await zoomTo(h, 0.5, 0.56);
        await h.dwell(1200);
        await zoomTo(h, 0.45, 0.56);
        await detail(h.page).filter({ hasText: 'Every saved point shown' }).waitFor();
        await h.dwell(3000);
      },
    },
    {
      name: 'Compare two',
      caption: 'Hiding three Runs leaves two to compare; double-click goes back to the whole 20 minutes.',
      run: async (h) => {
        for (const run of [RUNS[1], RUNS[2], RUNS[4]]) await h.click(button(h.page, nameOf(run)));
        await h.dwell(800);
        await h.moveTo(plot(h.page));
        await h.page.mouse.dblclick(...Object.values(await center(plot(h.page))));
        await h.wait(500);
        await h.dwell(2500);
      },
    },
  ],
};

/** The middle of an element, on the page. */
async function center(locator) {
  const { x, y, width, height } = await locator.boundingBox();
  return { x: x + width / 2, y: y + height / 2 };
}
