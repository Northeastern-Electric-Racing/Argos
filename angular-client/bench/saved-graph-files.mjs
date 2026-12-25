// Synthetic Runs (ten topics at 100 Hz for 20 minutes, 1.2M datapoints each) as saved graph files, made by the
// client's own code. To make some to open on the graph page by hand:
//
//   node bench/saved-graph-files.mjs <folder> [count] [--json]
//
// writes "Run 1.argosgraph", "Run 2.argosgraph", ... (3 of them by default); --json adds the JSON #861 would save.
import { mkdirSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';

// Node runs TypeScript, but wants the extension the client's imports leave out, and to be told these are modules
registerHooks({
  resolve(specifier, context, next) {
    const extension = context.parentURL?.endsWith('.ts') && specifier.startsWith('.') ? '.ts' : '';
    const resolved = next(specifier + extension, context);
    return resolved.url.endsWith('.ts') ? { ...resolved, format: 'module-typescript' } : resolved;
  }
});
const PAGES = '../src/pages';
const { syntheticRun, SYNTHETIC_TOPICS } = await import(`${PAGES}/overlay-bench/synthetic-run.utils.ts`);
const { timeAt, timeColumn, valueAt, valueColumn } = await import(
  `${PAGES}/graph-page/saved-graphs/packed-columns.utils.ts`
);
const { packSavedGraph, unpackSavedGraph } = await import(`${PAGES}/graph-page/saved-graphs/saved-graph-file.utils.ts`);
export { SYNTHETIC_TOPICS, syntheticRun, unpackSavedGraph };

const about = (run) => ({ name: `Run ${run}`, savedAt: 0 });

export const packedFile = (run, lines) =>
  packSavedGraph({
    ...about(run),
    source: `Run #${run}`,
    series: lines.map(({ topic, unit, times, values }) => ({
      topic,
      unit,
      lines: [{ times: timeColumn(times), values: valueColumn(values) }]
    }))
  });

/** A saved line's times and values, as the client reads them. */
export const pointsOf = ({ times, values }) => ({
  times: Array.from(times.raw, (_, i) => timeAt(times, i)),
  values: Array.from(times.raw, (_, i) => valueAt(values, i))
});

/** The JSON #861 saves and exports. */
export const jsonFile = (run, lines) =>
  JSON.stringify({
    id: run,
    ...about(run),
    graph: {
      version: 1,
      source: `Run #${run}`,
      series: lines.map(({ topic, unit, times, values }) => ({
        topic,
        unit,
        lines: [Array.from(times, (time, i) => [time, values[i]])]
      }))
    }
  });

/**
 * Answers the graph page's requests as a scylla-server with the synthetic topics, and these Runs (their lines, by
 * number); no other host is reached.
 */
export async function mockScylla(context, clientOrigin, runs = new Map()) {
  const answer = (path) => {
    const [, resource, topic, run] = path.split('/').map(decodeURIComponent);
    if (resource === 'datatypes') return SYNTHETIC_TOPICS.map(({ topic: name, unit }) => ({ name, unit }));
    if (resource === 'runs' && !topic) {
      return Array.from(runs, ([id, [{ times }]]) => ({
        id,
        driverName: 'Demo',
        locationName: 'Test Track',
        notes: '',
        time: times[0]
      }));
    }
    const line = resource === 'data' && runs.get(Number(run))?.find((candidate) => candidate.topic === topic);
    return line && Array.from(line.times, (time, i) => ({ time, values: [line.values[i]] }));
  };
  await context.route(
    (url) => url.origin !== clientOrigin,
    (route) => {
      const json = answer(new URL(route.request().url()).pathname);
      return json ? route.fulfill({ json, headers: { 'access-control-allow-origin': '*' } }) : route.abort();
    }
  );
  await context.routeWebSocket(/\/socket\.io\//, (ws) => ws.close());
}

if (process.argv[1] && resolvePath(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [folder, count = '3'] = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
  if (!folder) throw new Error('usage: node bench/saved-graph-files.mjs <folder> [count] [--json]');
  mkdirSync(folder, { recursive: true });
  for (let run = 1; run <= Number(count); run++) {
    const lines = syntheticRun(run);
    writeFileSync(join(folder, `Run ${run}.argosgraph`), await packedFile(run, lines));
    if (process.argv.includes('--json')) writeFileSync(join(folder, `Run ${run}.json`), jsonFile(run, lines));
    console.log(`Run ${run}`);
  }
}
