// A stand-in for scylla-server, for demos and checks of the real graph page with no backend: answers the page's
// requests to other origins, and speaks enough Socket.IO to stream live data for the topics the page subscribes to.
// Also makes the lap data those pages plot, and saved-graph files of it as #861's prototype exports them.

const DATA_TYPES = [
  { name: 'VCU/CarState/speed', unit: 'mph' },
  { name: 'DTI/Temps/Motor_Temperature', unit: 'C' },
];
/** How long a saved Run is, and how often its topics have a point. */
const RUN_MS = 75_000;
const PERIOD_MS = 50;

/** Topic i's value `s` seconds into a Run: speed round a 25 s lap, or a motor warming up. Higher `run`: faster, hotter. */
function lapValue(run, i, s) {
  const lap = (2 * Math.PI * s * (1 + 0.015 * run)) / 25;
  if (i === 1) return 24 + (13 + 2.2 * run) * (1 - Math.exp(-s / (38 - 3 * run))) + 0.7 * Math.sin(lap - 1);
  return 58 + 1.7 * run + 13 * Math.sin(lap) + 6 * Math.sin(2 * lap + 0.6 + 0.12 * run) + 2.5 * Math.sin(5 * lap);
}

module.exports = {
  DATA_TYPES,
  /** The graph page with both topics selected. */
  ROUTE: `/graph?topics=${DATA_TYPES.map(({ name }) => name).join(',')}`,

  /** Answers for scylla-server from now on; reload after it. `live.run` is where the live Run sits among the saved ones. */
  install: async (page, live = { run: 1.6 }) => {
    const origin = new URL(page.url()).origin;
    const headers = { 'access-control-allow-origin': '*' };
    await page.route(
      (url) => url.origin !== origin,
      async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!url.pathname.startsWith('/socket.io/')) {
          const json = url.pathname === '/datatypes' ? DATA_TYPES : [];
          return route.fulfill({ headers, json });
        }
        // Long-polling, which Socket.IO connects by before it upgrades to a WebSocket
        const reply = (body) => route.fulfill({ headers, contentType: 'text/plain', body });
        if (request.method() === 'POST') return reply('ok');
        if (!url.searchParams.has('sid')) {
          polled = false;
          const pings = { pingInterval: 600_000, pingTimeout: 600_000, maxPayload: 1_000_000 };
          return reply(`0${JSON.stringify({ sid: 'demo', upgrades: ['websocket'], ...pings })}`);
        }
        if (!polled) {
          polled = true;
          return reply('40{"sid":"demo"}');
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
        return reply('6').catch(() => {});
      },
    );
    let polled = false;
    await page.routeWebSocket(/\/socket\.io\//, (ws) => {
      let timer;
      const startedAt = Date.now();
      ws.onMessage((message) => {
        if (message === '2probe') ws.send('3probe');
        if (message !== '5') return;
        timer = setInterval(() => {
          const timestamp = Date.now();
          DATA_TYPES.forEach(({ name, unit }, i) => {
            const value = lapValue(live.run, i, (timestamp - (live.startedAt ?? startedAt)) / 1000);
            const data = { runId: 24, name, unit, values: [String(value)], timestamp };
            ws.send(`42${JSON.stringify(['data', JSON.stringify(data)])}`);
          });
        }, PERIOD_MS);
      });
      ws.onClose(() => clearInterval(timer));
      page.once('close', () => clearInterval(timer));
    });
  },

  /** A file of saved Run `run`, recorded a week ago, for a file input: `ms` long, or as long as the others. */
  savedGraphFile: (name, run, ms = RUN_MS) => {
    const start = Date.now() - (7 * 24 + run) * 3_600_000;
    const series = DATA_TYPES.map(({ name: topic, unit }, i) => ({
      topic,
      unit,
      lines: [Array.from({ length: ms / PERIOD_MS + 1 }, (_, k) => [start + k * PERIOD_MS, lapValue(run, i, (k * PERIOD_MS) / 1000)])],
    }));
    const graph = { version: 1, source: name, series };
    return {
      name: `${name}.json`,
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ id: run + 1, name, savedAt: start + ms, graph })),
    };
  },

  /** Picks files with the page's Add Saved Graphs button, as a user would. */
  addSavedGraphs: async (page, click, files) => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), click()]);
    await chooser.setFiles(files);
    await page.locator('saved-legend button').nth(files.length - 1).waitFor();
  },
};
