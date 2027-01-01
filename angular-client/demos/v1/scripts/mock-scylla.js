// A stand-in for scylla-server, answered inside the browser through Playwright routes, for demos that need no backend:
// the REST calls the graph page makes, saved graphs (#861's API) kept in memory, and live values over Socket.IO's
// long-polling transport for the topics the page subscribes to, with 30 s of history sent first.
const TOPICS = {
  'BMS/Pack/Voltage': { unit: 'V', value: (s) => 392 + 6 * Math.sin(s / 6) + Math.sin(s * 1.7) },
  'BMS/Pack/Current': { unit: 'A', value: (s) => 80 + 70 * Math.sin(s / 6 + 2.6) + 6 * Math.sin(s * 2.3) },
  'BMS/Pack/SoC': { unit: '%', value: (s) => 87 - (s % 600) / 60 },
  'BMS/Status/Temp_Average': { unit: 'C', value: (s) => 38 + 2 * Math.sin(s / 20) },
  'DTI/RPM/ERPM': { unit: 'rpm', value: (s) => 9000 + 5000 * Math.sin(s / 6) },
  'VCU/CarState/speed': { unit: 'mph', value: (s) => 34 + 16 * Math.sin(s / 6) + 1.5 * Math.sin(s * 1.3) },
};
const HISTORY_MS = 30_000;
const PERIOD_MS = 100;

const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': '*', 'access-control-allow-headers': '*' };
const json = (route, body) => route.fulfill({ json: body, headers: cors });

/** One live value as scylla-server broadcasts it, in a Socket.IO packet. */
const packet = (name, time) => {
  const { unit, value } = TOPICS[name];
  const data = { runId: 12, name, unit, values: [value(time / 1000)], timestamp: time };
  return `42${JSON.stringify(['data', JSON.stringify(data)])}`;
};

module.exports = {
  /** Answers scylla-server's requests on this page, and reloads so the app starts against it. Call in ready. */
  install: async (page, { savedGraphs = true } = {}) => {
    const graphs = [];
    const sentUntil = new Map(); // topic -> time of its last value sent
    let topics = [];
    let greeted = false;

    await page.route('http://localhost:8000/**', async (route) => {
      const request = route.request();
      const path = decodeURIComponent(new URL(request.url()).pathname);
      if (path === '/datatypes') return json(route, Object.entries(TOPICS).map(([name, { unit }]) => ({ name, unit })));
      if (path === '/runs') return json(route, []);
      if (path.startsWith('/graphs') && savedGraphs) {
        if (path === '/graphs') return json(route, graphs.map(({ graph: _, ...summary }) => summary));
        if (path !== '/graphs/add') return json(route, graphs.find(({ id }) => path === `/graphs/${id}`));
        graphs.unshift({ id: graphs.length + 1, savedAt: Date.now(), ...request.postDataJSON() });
        return json(route, graphs[0]);
      }
      return route.fulfill({ status: 404, body: 'Not found', headers: cors });
    });

    // Socket.IO over HTTP long-polling (Engine.IO 4): a handshake, posts from the client, and polls held for values
    await page.route('http://localhost:8000/socket.io/**', async (route) => {
      const request = route.request();
      const text = (body) => route.fulfill({ body, contentType: 'text/plain', headers: cors }).catch(() => {});
      if (!new URL(request.url()).searchParams.has('sid')) {
        greeted = false;
        sentUntil.clear();
        return text('0{"sid":"demo","upgrades":[],"pingInterval":1000000,"pingTimeout":1000000,"maxPayload":1000000}');
      }
      if (request.method() === 'POST') {
        const list = (request.postData() ?? '').split('\x1e').filter((p) => p.startsWith('42["set_subscriptions"')).pop();
        if (list) topics = JSON.parse(list.slice(2))[1].topics.filter((topic) => topic in TOPICS);
        return text('ok');
      }
      if (!greeted) {
        greeted = true;
        return text('40{"sid":"demo"}');
      }
      await new Promise((resolve) => setTimeout(resolve, PERIOD_MS));
      const now = Date.now();
      const packets = topics.flatMap((topic) => {
        const values = [];
        for (let t = (sentUntil.get(topic) ?? now - HISTORY_MS) + PERIOD_MS; t <= now; t += PERIOD_MS) {
          values.push(packet(topic, t));
          sentUntil.set(topic, t);
        }
        return values;
      });
      return text(packets.join('\x1e') || '6'); // 6 is Engine.IO's no-op
    });
    await page.reload();
  },
};
