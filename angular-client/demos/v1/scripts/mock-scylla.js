// Answers scylla-server's requests from the page, so a demo of client-only behaviour needs no backend: a few topics
// with steady waves for data, one Run, and #861's saved-graph routes, kept in memory.
const TOPICS = [
  ['BMS/Pack/SoC', '%', (s) => [82 - s / 60 + Math.sin(s / 9) * 0.4]],
  ['BMS/Pack/Voltage', 'V', (s) => [392 - s / 30 + Math.sin(s / 7) * 3]],
  ['BMS/Cells/Temp_Avg_Value', 'C', (s) => [38 + s / 40 + Math.sin(s / 25)]],
  ['MPU/State/Speed', 'mph', (s) => [34 + Math.sin(s / 11) * 22 + Math.sin(s / 3) * 3]],
];

const wave = (values, time, before) =>
  Array.from({ length: before * 120 }, (_, i) => {
    const s = i / 2;
    return { time: String(time - before * 60000 + s * 1000), unit: '', values: values(s).map((v) => v.toFixed(3)) };
  });

/** Installs the answers; call it before the page loads (or reload after). */
module.exports = async (page) => {
  const graphs = [];
  await page.routeWebSocket(/\/socket\.io\//, () => {});
  await page.route(/^http:\/\/localhost:8000\//, async (route) => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    const json = (body, status = 200) => route.fulfill({ status, json: body, headers });
    if (pathname.startsWith('/socket.io/')) return; // left waiting: refusing it would log an error a second
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (pathname === '/datatypes') return json(TOPICS.map(([name, unit]) => ({ name, unit })));
    if (pathname === '/runs') {
      return json([{ id: 12, locationName: 'Test Track', driverName: 'Demo', time: Date.now(), notes: '' }]);
    }
    if (pathname.startsWith('/data/')) {
      const topic = TOPICS.find(([name]) => name === decodeURIComponent(pathname.split('/')[2]));
      const time = Number(searchParams.get('time') ?? Date.now());
      return json(topic ? wave(topic[2], time, Number(searchParams.get('before') ?? 5)) : []);
    }
    if (pathname === '/graphs') return json(graphs.map(({ graph, ...listed }) => listed).reverse());
    if (pathname === '/graphs/add') {
      const saved = { id: graphs.length + 1, savedAt: Date.now(), ...request.postDataJSON() };
      graphs.push(saved);
      return json({ id: saved.id, name: saved.name, savedAt: saved.savedAt });
    }
    if (pathname.startsWith('/graphs/')) return json(graphs.find(({ id }) => id === Number(pathname.split('/')[2])));
    return route.abort('connectionrefused');
  });
};
