// serve.js <browser folder> [port]: serves a production build of the client as nginx.conf does (a missing file answers
// with index.html, nothing is compressed), with a stand-in for scylla-server under /api, so the graph page works with
// no backend: two topics with historical data, one Run, and saved graphs kept in memory. No live data.
//   npx ng build --configuration production && node bench/serve.js dist/angular-client/browser 4233
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml' };
const TOPICS = { 'BMS/Pack/Voltage': 'V', 'VCU/CarState/speed': 'mph' };
// A build that has been up for ten days: with no Cache-Control, a browser reuses its files for a tenth of their age
const DEPLOYED = new Date(Date.now() - 10 * 24 * 3600 * 1000).toUTCString();

/** scylla-server's answer to a request, or undefined for one it does not serve. `graphs` holds the saved graphs. */
function scylla(method, url, body, graphs) {
  const { pathname, searchParams } = new URL(url, 'http://argos');
  const [, resource, name, id] = decodeURIComponent(pathname).match(/^\/(datatypes|runs|graphs|data)(?:\/(add|delete)?\/?(.*))?$/) ?? [];
  if (resource === 'datatypes') return Object.entries(TOPICS).map(([topic, unit]) => ({ name: topic, unit }));
  if (resource === 'runs') return [{ id: 12, driverName: 'Demo', locationName: 'Test Track', notes: '', time: Date.now() }];
  if (resource === 'data') {
    // 25 ms apart, as the car sends them, for the minutes asked for (five for a Run)
    const end = Number(searchParams.get('time') ?? Date.now());
    const length = Math.min((Number(searchParams.get('before') ?? 5) * 60000) / 25, 12000);
    const [middle, swing] = id.includes('Voltage') ? [390, 14] : [32, 24];
    return Array.from({ length }, (_, i) => ({
      time: end - (length - i) * 25,
      values: [Number((middle + swing * Math.sin(i / 160) + (swing / 6) * Math.sin(i / 23)).toFixed(3))]
    }));
  }
  if (resource !== 'graphs') return undefined;
  if (name === 'add' && method === 'PUT') {
    const saved = { id: Date.now(), savedAt: Date.now(), ...JSON.parse(body) };
    graphs.unshift(saved);
    return { ...saved, graph: undefined };
  }
  const at = graphs.findIndex((graph) => String(graph.id) === id);
  if (name === 'delete' && method === 'POST' && at >= 0) return graphs.splice(at, 1) && 'Saved graph deleted!';
  return id ? graphs[at] : graphs.map((graph) => ({ ...graph, graph: undefined }));
}

/** Serves `options.root` until closed. Change `root` to swap the build, or add a file's name to `gone` to replace it. */
function serve(options, port) {
  const graphs = [];
  const gone = (options.gone ??= new Set());
  const server = http.createServer(async (request, response) => {
    const url = request.url.split('?')[0];
    if (url.startsWith('/api/')) {
      const body = (await Array.fromAsync(request)).join('');
      const answer = scylla(request.method, request.url.slice(4), body, graphs);
      response.writeHead(answer === undefined ? 404 : 200, { 'Content-Type': 'application/json' });
      return response.end(JSON.stringify(answer ?? 'Not found'));
    }
    if (url === '/assets/env.js') {
      response.writeHead(200, { 'Content-Type': TYPES['.js'] });
      return response.end(`window.__env = { BACKEND_URL: location.origin + '/api' };`);
    }
    const asked = path.join(options.root, path.normalize(url));
    const found = !gone.has(path.basename(url)) && fs.statSync(asked, { throwIfNoEntry: false })?.isFile();
    const file = found ? asked : path.join(options.root, 'index.html');
    const headers = { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'Last-Modified': DEPLOYED };
    if (request.headers['if-modified-since'] === DEPLOYED) return response.writeHead(304, headers).end();
    response.writeHead(200, { ...headers, 'Content-Length': fs.statSync(file).size });
    fs.createReadStream(file).pipe(response);
  });
  return new Promise((resolve) => server.listen(port, () => resolve(server)));
}

module.exports = { serve };

if (require.main === module) {
  const [root, port = '4233'] = process.argv.slice(2);
  if (!root) throw new Error('usage: serve.js <browser folder> [port]');
  serve({ root: path.resolve(root) }, Number(port)).then(() => console.log(`http://localhost:${port}/graph`));
}
