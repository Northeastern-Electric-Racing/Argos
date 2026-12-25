// A stand-in for scylla-server, in the browser (Playwright routes), for demos and benchmarks of the graph page that
// need no backend: a few topics, one Run with 5 minutes of data at 2 Hz, and the saved-graph routes of spike #861.
const TOPICS = {
  'BMS/Pack/Voltage': { unit: 'V', at: (s) => 396 - s * 0.02 + 3 * Math.sin(s / 9) },
  'BMS/Pack/Current': { unit: 'A', at: (s) => 60 + 45 * Math.sin(s / 11) + 12 * Math.sin(s / 2.3) },
  'BMS/Status/Temp_Average': { unit: 'C', at: (s) => 31 + s * 0.03 + Math.sin(s / 20) },
  'DTI/RPM/ERPM': { unit: 'rpm', at: (s) => 9000 + 6500 * Math.sin(s / 11) },
  'VCU/CarState/speed': { unit: 'mph', at: (s) => 28 + 21 * Math.sin(s / 11) },
};
const SECONDS = 300;
const RUN = { id: 12, locationName: 'Test Track', driverName: 'Demo', notes: '' };

/** Answers everything the page asks scylla-server for. `server.up = false` takes its saved-graph routes down. */
async function mockServer(page) {
  const server = { up: true, graphs: [] };
  const start = Date.now() - SECONDS * 1000;
  const series = ({ unit, at }) =>
    Array.from({ length: SECONDS * 2 }, (_, i) => ({ time: start + i * 500, unit, values: [at(i / 2).toFixed(2)] }));

  await page.route(/:8000\//, (route) => {
    const { pathname } = new URL(route.request().url());
    const answer = (json) => route.fulfill({ json, headers: { 'access-control-allow-origin': '*' } });
    if (pathname.startsWith('/graphs')) {
      if (!server.up) return route.abort('connectionrefused');
      if (pathname === '/graphs/add') {
        server.graphs.push(route.request().postDataJSON());
        return answer({ id: server.graphs.length });
      }
      return answer(server.graphs[Number(pathname.split('/')[2]) - 1]);
    }
    if (pathname === '/datatypes') return answer(Object.entries(TOPICS).map(([name, { unit }]) => ({ name, unit })));
    if (pathname === '/runs') return answer([{ ...RUN, time: start }]);
    const topic = TOPICS[decodeURIComponent(pathname.split('/')[2] ?? '')];
    if (pathname.startsWith('/data/') && topic) return answer(series(topic));
    return route.abort('connectionrefused'); // Socket.IO, and what the page can do without
  });
  return server;
}

/** Opens Run #12 with two topics, from the graph page. */
async function showRun(page, url = '') {
  if (url) await page.goto(`${url}/graph?topics=BMS/Pack/Voltage,BMS/Pack/Current`);
  await page.getByRole('button', { name: 'Select Run', exact: true }).click();
  await page.getByRole('button', { name: 'Select this Run' }).click();
  // Picking a Run doesn't refresh the page by itself; the clock in the nav bar does, but phones have none
  const axes = page.getByRole('button', { name: 'Tog Mult Yaxis' });
  await axes.click();
  await axes.click();
  await page.locator('graph').getByRole('button', { name: 'Save Graph', exact: true, disabled: false }).waitFor();
}

module.exports = { mockServer, showRun };
