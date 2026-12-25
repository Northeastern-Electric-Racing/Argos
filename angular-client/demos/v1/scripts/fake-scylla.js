// A stand-in for scylla-server, for demos that need live data but no backend: it answers the page's requests to
// BACKEND_URL itself, with one past Run over REST and made-up live data over Socket.IO (as HTTP long polling, whose
// packets need no browser WebSocket). Nothing leaves the browser.

const SAMPLE_MS = 20;
/** How long a poll waits before it brings back whatever is due, so about 60 updates a second at best. */
const POLL_MS = 10;
const RUN_START = Date.now() - 26 * 3600 * 1000;
const RUN_MS = 3 * 60 * 1000;

const wave = (t, period, phase = 0) => Math.sin((2 * Math.PI * t) / period + phase);
/** Up from 0 to 1 and back over `width` ms around `at`, once every `every` ms. */
const burst = (t, at, width, every) => Math.exp(-((((t - at) % every) / width) ** 2));

/** Each topic's value `t` ms into a Run; `driver` is 0 for the past Run and 1 for the live one, which runs a bit quicker. */
const TOPICS = {
  'MPU/State/Speed': {
    unit: 'mph',
    value: (t, driver) => 34 + 3 * driver + 15 * wave(t, 6200, 0.35 * driver) + 5 * wave(t, 2300, 0.6 * driver) + 0.6 * wave(t, 170),
  },
  'DTI/Power/DC_Current': {
    unit: 'A',
    value: (t, driver) =>
      70 + 6 * driver + 22 * wave(t, 6200, 1.2 + 0.35 * driver) + 2.5 * wave(t, 260) + 95 * burst(t, 13_000 + 500 * driver, 900, 40_000),
  },
  'DTI/Temps/Motor_Temperature': { unit: 'C', value: (t, driver) => 12 + t / 9000 - 2 * driver + 0.8 * wave(t, 9000) },
};

const round = (value) => (Math.round(value * 100) / 100).toString();
const pastData = (topic) =>
  Array.from({ length: RUN_MS / SAMPLE_MS }, (_, i) => ({
    values: [round(TOPICS[topic].value(i * SAMPLE_MS, 0))],
    time: String(RUN_START + i * SAMPLE_MS),
  }));

const RUN = { id: 12, driverName: 'Demo', locationName: 'Test Track', notes: 'Endurance practice', time: RUN_START };

module.exports = {
  TOPICS: Object.keys(TOPICS),
  /** Answers for scylla-server from now on, live data included, and reloads the page to start from there. */
  install: async (page) => {
    const backend = new URL(await page.evaluate(() => window.__env.BACKEND_URL)).origin;
    // Until start(), the live car waits at the line: every topic holds its first value
    let liveFrom = Infinity;
    let due = Date.now();
    let subscribed = [];
    /** The packets waiting for the next poll, before any live data. */
    let waiting = [];

    /** Every subscribed topic's samples up to now, as `data` events. */
    const livePackets = () => {
      const packets = [];
      for (const now = Date.now(); due <= now; due += SAMPLE_MS) {
        for (const name of subscribed.filter((topic) => topic in TOPICS)) {
          const values = [round(TOPICS[name].value(Math.max(0, due - liveFrom), 1))];
          packets.push('42' + JSON.stringify(['data', JSON.stringify({ runId: 13, name, unit: TOPICS[name].unit, values, timestamp: due })]));
        }
      }
      return packets;
    };

    const socketIo = async (route) => {
      const request = route.request();
      const reply = (body) => route.fulfill({ body, contentType: 'text/plain', headers: { 'access-control-allow-origin': '*' } });
      if (request.method() === 'POST') {
        for (const packet of (request.postData() ?? '').split('\x1e')) {
          if (packet.startsWith('40')) waiting.push('40{"sid":"demo"}');
          if (packet.startsWith('42["set_subscriptions"')) subscribed = JSON.parse(packet.slice(2))[1].topics;
        }
        return reply('ok');
      }
      if (!new URL(request.url()).searchParams.has('sid')) {
        return reply('0{"sid":"demo","upgrades":[],"pingInterval":3600000,"pingTimeout":3600000,"maxPayload":1000000}');
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      const packets = [...waiting.splice(0), ...livePackets()];
      return reply(packets.length ? packets.join('\x1e') : '6'); // 6: nothing yet, ask again
    };

    const rest = (path) => {
      if (path === '/datatypes') return Object.entries(TOPICS).map(([name, { unit }]) => ({ name, unit }));
      if (path === '/runs') return [RUN];
      const topic = decodeURIComponent(path.match(/^\/data\/([^/]+)/)?.[1] ?? '');
      return topic in TOPICS ? pastData(topic) : [];
    };

    await page.context().route(
      (url) => url.origin === backend,
      async (route) => {
        const { pathname } = new URL(route.request().url());
        // The page may be gone by the time a poll is answered
        if (pathname.startsWith('/socket.io/')) return socketIo(route).catch(() => {});
        return route.fulfill({ json: rest(pathname), headers: { 'access-control-allow-origin': '*' } });
      },
    );
    await page.reload();
    return {
      /** Sends the live car off. */
      start: () => {
        liveFrom = Date.now();
      },
    };
  },
};
