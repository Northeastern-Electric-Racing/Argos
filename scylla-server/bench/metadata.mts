// Measures experimental metadata in the argos database through a running scylla, with Node 24 and psql on the PATH:
//
//   node bench/metadata.mts volume 1 10 100     fill to each multiple of a busy test day, then time writes and reads
//   node bench/metadata.mts impact 6            rounds of tracks, laps and telemetry with and without metadata load
//   node bench/metadata.mts live 3 <zenoh conf>    rounds of 10,000 live datapoints a second, counting those stored
//   node bench/metadata.mts outage <container> <restart|stop|kill>    writes through the argos database going away
//
// `live` needs `cargo build --release --example telemetry_load`, and a conf that reaches the scylla being measured.
//
// Set SCYLLA_URL, DATABASE_URL and ARGOS_DATABASE_URL to throwaway ones: it deletes its own kinds of metadata before it
// fills them again, and 100x a busy test day is 6 GB and a round of `impact` about 2 GB. Run scylla in release mode
// (`cargo run --release`).

import { execFile, execFileSync, fork, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const SCYLLA = process.env.SCYLLA_URL ?? 'http://127.0.0.1:8000';
const BATCH = 1000;
const WRITERS = 4;

// ---- What a busy test day is assumed to make: 300,000 records over 8 hours

const DAY_START_MS = Date.UTC(2026, 11, 24, 14);
const DAY_MS = 8 * 3600 * 1000;
const PAGES = ['graph', 'map', 'bms', 'faults'];
const NOTE = 'Rear steps out on corner exit once the tires are hot, better after two slow laps. '.repeat(6);

type Rng = () => number;
type Kind = { perDay: number; source: (i: number) => string; data: (i: number, rng: Rng) => string };

const KINDS: Record<string, Kind> = {
  // 8 viewers reporting once a second
  'client-health': {
    perDay: 230_400,
    source: (i) => `viewer-${i % 8}`,
    data: (i, rng) =>
      `{"fps":${(50 + rng() * 10).toFixed(1)},"latencyMs":${(20 + rng() * 80).toFixed(1)},"heapMb":${(180 + rng() * 90).toFixed(1)},"page":"${PAGES[i % 4]}"}`
  },
  // one weather station, once a second
  weather: {
    perDay: 28_800,
    source: () => '',
    data: (_, rng) =>
      `{"airC":${(18 + rng() * 3).toFixed(2)},"trackC":${(25 + rng() * 9).toFixed(2)},"windMps":${(rng() * 6).toFixed(2)},"humidity":${(40 + rng() * 9).toFixed(1)}}`
  },
  // 8 viewers clicking about every 6 seconds
  'page-event': {
    perDay: 40_000,
    source: (i) => `viewer-${i % 8}`,
    data: (i, rng) => `{"page":"${PAGES[Math.floor(rng() * 4)]}","action":"click","target":"topic-row-${i % 40}"}`
  },
  // about 500 characters, every 36 seconds
  'driver-note': {
    perDay: 800,
    source: (i) => `driver-${i % 4}`,
    data: (i) => `{"corner":${i % 12},"note":"${NOTE}"}`
  }
};

const rngFrom = (seed: number): Rng => {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
};

const batchOf = (kind: Kind, from: number, to: number, stepMs: number, startMs: number, rng: Rng): string => {
  const records: string[] = [];
  for (let i = from; i < to; i++)
    records.push(`{"timeMs":${(startMs + i * stepMs).toFixed(3)},"source":"${kind.source(i)}","data":${kind.data(i, rng)}}`);
  return `[${records.join(',')}]`;
};

// ---- Requests and timing

const call = async (method: string, path: string, body?: string | FormData): Promise<{ status: number; text: string }> => {
  const response = await fetch(SCYLLA + path, {
    method,
    body,
    headers: typeof body === 'string' ? { 'content-type': 'application/json' } : undefined
  });
  return { status: response.status, text: await response.text() };
};

const must = async (method: string, path: string, body?: string | FormData): Promise<string> => {
  const { status, text } = await call(method, path, body);
  if (status !== 200) throw new Error(`${method} ${path}: ${status} ${text}`);
  return text;
};

const timed = async (what: () => Promise<unknown>): Promise<number> => {
  const started = performance.now();
  await what();
  return performance.now() - started;
};

const at = (sorted: number[], quantile: number): number =>
  sorted[Math.max(0, Math.ceil(sorted.length * quantile) - 1)] ?? NaN;
const ms = (value: number): string => (value >= 100 ? value.toFixed(0) : value.toFixed(1)).padStart(8);
const rate = (value: number): string => Math.round(value).toLocaleString('en-US').padStart(9);

const report = (name: string, times: number[], failed = 0): void => {
  const sorted = times.toSorted((a, b) => a - b);
  const [median, p95, p99, max] = [0.5, 0.95, 0.99, 1].map((quantile) => ms(at(sorted, quantile)));
  console.log(
    `  ${name.padEnd(46)} median ${median}  p95 ${p95}  p99 ${p99}  max ${max} ms  n ${times.length}${failed ? `  FAILED ${failed}` : ''}`
  );
};

/** Runs `job` for each of 0 to `count` - 1, `width` at a time */
const inParallel = async (count: number, width: number, job: (i: number) => Promise<unknown>): Promise<void> => {
  let next = 0;
  await Promise.all(
    Array.from({ length: width }, async () => {
      while (next < count) await job(next++);
    })
  );
};

/** A psql session, so asking it something costs no new process or connection */
const openSql = (url: string | undefined) => {
  if (!url) throw new Error('Set DATABASE_URL and ARGOS_DATABASE_URL');
  const psql = spawn('psql', ['-qAtX', url], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: psql.stdout })[Symbol.asyncIterator]();
  return {
    /** The one value `query` returns; any more would be taken for the answer to the next one */
    ask: async (query: string): Promise<string> => {
      psql.stdin.write(`${query};\n`);
      return (await lines.next()).value as string;
    },
    close: () => psql.stdin.end()
  };
};

// ---- volume

const fill = async (scale: number): Promise<{ perSecond: number; retries: number }> => {
  let written = 0;
  let retries = 0;
  const started = performance.now();
  for (const [name, kind] of Object.entries(KINDS)) {
    const count = kind.perDay * scale;
    const batches = Math.ceil(count / BATCH);
    await inParallel(batches, WRITERS, async (b) => {
      const body = batchOf(kind, b * BATCH, Math.min(count, (b + 1) * BATCH), DAY_MS / count, DAY_START_MS, rngFrom(b));
      // as a client should, since a batch is only stored once
      while ((await call('POST', `/metadata/${name}`, body)).status !== 200) {
        retries++;
        await sleep(250);
      }
    });
    written += count;
  }
  return { perSecond: written / ((performance.now() - started) / 1000), retries };
};

const inDay = (lengthMs: number, rng: Rng): string => {
  const from = Math.round(DAY_START_MS + rng() * (DAY_MS - lengthMs));
  return `from=${from}&to=${from + lengthMs}`;
};
const MINUTES_10 = 600_000;
const HOUR = 3_600_000;
const DAY_GRAPH = `/metadata/client-health/buckets?field=latencyMs&from=${DAY_START_MS}&to=${DAY_START_MS + DAY_MS}`;

const READS: [name: string, path: (rng: Rng) => string][] = [
  ['newest 100 of a kind', () => '/metadata/client-health?limit=100'],
  ['1,000 records from 10 minutes', (rng) => `/metadata/client-health?limit=1000&${inDay(MINUTES_10, rng)}`],
  [
    'newest 100 clicks on the map page in an hour',
    (rng) => `/metadata/page-event?where=${encodeURIComponent('{"page":"map"}')}&${inDay(HOUR, rng)}`
  ],
  ['up to 1,000 driver notes from an hour', (rng) => `/metadata/driver-note?limit=1000&${inDay(HOUR, rng)}`],
  ['graph of latency over 10 minutes', (rng) => `/metadata/client-health/buckets?field=latencyMs&${inDay(MINUTES_10, rng)}`],
  ['list of kinds', () => '/metadata']
];

const timeReads = async (name: string, path: (rng: Rng) => string, count: number): Promise<void> => {
  const rng = rngFrom(7);
  const times: number[] = [];
  let failed = 0;
  for (let i = 0; i < count; i++) {
    const url = path(rng);
    times.push(await timed(async () => ((await call('GET', url)).status === 200 ? 0 : failed++)));
  }
  report(name, times, failed);
};

const volume = async (scales: number[]): Promise<void> => {
  const sql = openSql(process.env.ARGOS_DATABASE_URL);
  for (const scale of scales) {
    for (const name of [...Object.keys(KINDS), 'single']) {
      const dropped = await timed(() => call('POST', `/metadata/${name}/delete`));
      if (name === 'client-health') console.log(`(dropping the last client-health took ${ms(dropped).trim()} ms)`);
      await must('PUT', `/metadata/${name}`);
    }
    const { perSecond, retries } = await fill(scale);
    // autovacuum keeps up with this over a real day, but not with a day written in seconds
    await sql.ask('ANALYZE metadata; SELECT 1');
    const partitions = `pg_partition_tree('metadata') WHERE isleaf`;
    const records = await sql.ask('SELECT count(*) FROM metadata');
    const size = (what: string) => sql.ask(`SELECT round(sum(${what}(relid)) / 1e6) FROM ${partitions}`);
    const [table, index] = [Number(await size('pg_table_size')), Number(await size('pg_indexes_size'))];
    console.log(`\n${scale}x a busy test day: ${Number(records).toLocaleString('en-US')} records`);
    console.log(
      `  on disk: table ${table} MB, index ${index} MB, ${Math.round(((table + index) * 1e6) / Number(records))} bytes a record`
    );
    console.log(
      `  written in batches of ${BATCH}, ${WRITERS} at once: ${rate(perSecond).trim()} records/s, ${retries} batches sent again`
    );

    let singles = 0;
    const single: number[] = [];
    const until = performance.now() + 5000;
    await Promise.all(
      Array.from({ length: 8 }, async (_, writer) => {
        while (performance.now() < until) {
          const body = `[{"timeMs":${DAY_START_MS + singles++},"source":"w${writer}","data":{"n":1}}]`;
          single.push(await timed(() => must('POST', '/metadata/single', body)));
        }
      })
    );
    console.log(`  written one at a time, 8 at once: ${rate(singles / 5).trim()} records/s`);
    report('one record written', single);
    for (const [name, path] of READS) await timeReads(name, path, 300);
    await timeReads('graph of latency over the whole day', () => DAY_GRAPH, 20);
  }
  sql.close();
};

// ---- impact

/** Metadata load until killed, in its own process so it can't hold up this one's timing */
const load = async (mode: string): Promise<void> => {
  const kind = KINDS['client-health'];
  // after everything else, and never the same twice
  const startMs = Date.now() + 366 * 24 * HOUR;
  const rng = rngFrom(Date.now());
  let batch = 0;
  let written = 0;
  const write = async (size: number): Promise<void> => {
    const from = batch++ * size;
    if ((await call('POST', '/metadata/client-health', batchOf(kind, from, from + size, 0.01, startMs, rng))).status === 200)
      written += size;
  };
  const read = async (i: number): Promise<void> => {
    await call('GET', READS[i % READS.length][1](rng));
  };
  process.on('message', () => process.send?.(written));
  if (mode === 'paced') {
    // 100 busy test days' records spread over 8 hours, and five reads a second
    setInterval(() => void write(104), 100);
    let reads = 0;
    setInterval(() => void read(reads++), 200);
    return;
  }
  await Promise.all([
    ...Array.from({ length: WRITERS }, async () => {
      while (true) await write(BATCH);
    }),
    ...Array.from({ length: mode === 'flat out' ? WRITERS : 0 }, async (_, reader) => {
      for (let i = reader; ; i++) await (i % 20 === 0 ? call('GET', DAY_GRAPH) : read(i));
    })
  ]);
};

/** A logger file of `count` datapoints, as length-delimited PlaybackData protobufs */
const loggerFile = (count: number, topics: string[], startUs: number): Buffer => {
  const encoded = topics.map((topic) => Buffer.from(topic));
  const out = Buffer.alloc(count * 64);
  let end = 0;
  for (let i = 0; i < count; i++) {
    const topic = encoded[i % encoded.length];
    const lengthAt = end++;
    end = out.writeUInt8(0x0a, end);
    end = out.writeUInt8(topic.length, end);
    end += topic.copy(out, end);
    end = out.writeUInt8(0x18, end);
    for (let us = startUs + i; ; us = Math.floor(us / 128)) {
      end = out.writeUInt8(us >= 128 ? (us % 128) + 128 : us, end);
      if (us < 128) break;
    }
    end = out.writeUInt8(0x22, end);
    end = out.writeUInt8(4, end);
    end = out.writeFloatLE(i % 100, end);
    out.writeUInt8(end - lengthAt - 1, lengthAt);
  }
  return out.subarray(0, end);
};

const TOPICS = Array.from({ length: 20 }, (_, i) => `Bench/Telemetry/Topic_${i}`);
const DATAPOINTS = 300_000;

type Sql = ReturnType<typeof openSql>;

/** Datapoints a second into the car database, by the path a logger file takes through scylla's batch upload */
const telemetryRate = async (car: Sql): Promise<number> => {
  const runId: number = JSON.parse(await must('POST', '/runs/new')).id;
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(loggerFile(DATAPOINTS, TOPICS, (Date.now() + 1000) * 1000))]));
  const took = await timed(async () => {
    await must('POST', '/insert/log', form);
    while (Number(await car.ask(`SELECT count(*) FROM data WHERE "runId" = ${runId}`)) < DATAPOINTS) await sleep(20);
  });
  return DATAPOINTS / (took / 1000);
};

const LINE = '{"a":{"lat":42.337,"lon":-71.087},"b":{"lat":42.338,"lon":-71.086}}';

const CONDITIONS = ['no load', 'paced', 'flat out', 'writes only, flat out'] as const;

const impact = async (rounds: number): Promise<void> => {
  const car = openSql(process.env.DATABASE_URL);
  await car.ask(
    `INSERT INTO data_type (name, unit) VALUES ${TOPICS.map((topic) => `('${topic}', '')`).join()} ON CONFLICT DO NOTHING; SELECT 1`
  );
  const routes = ['PUT /tracks/add', 'PUT /tracks/edit/{id}/start', 'POST /tracks/delete/{id}', 'GET /trace/{runId}'];
  const results = CONDITIONS.map(() => ({
    times: routes.map((): number[] => []),
    telemetry: [] as number[],
    written: [] as number[]
  }));

  for (let round = 0; round < rounds; round++) {
    for (let turn = 0; turn < CONDITIONS.length; turn++) {
      // each round starts with a different one, so none always follows the heaviest
      const which = (round + turn) % CONDITIONS.length;
      const result = results[which];
      const child =
        CONDITIONS[which] === 'no load' ? undefined : fork(fileURLToPath(import.meta.url), ['load', CONDITIONS[which]]);
      await sleep(2000);
      const started = performance.now();
      for (let i = 0; i < 100; i++) {
        let id = 0;
        result.times[0].push(
          await timed(async () => (id = JSON.parse(await must('PUT', '/tracks/add', '{"name":"Bench"}')).id))
        );
        result.times[1].push(await timed(() => must('PUT', `/tracks/edit/${id}/start`, LINE)));
        result.times[2].push(await timed(() => must('POST', `/tracks/delete/${id}`)));
        result.times[3].push(await timed(() => must('GET', '/trace/1')));
      }
      for (let i = 0; i < 3; i++) result.telemetry.push(await telemetryRate(car));
      if (child) {
        const written = await new Promise<number>((resolve) => {
          child.once('message', (count) => resolve(count as number));
          child.send('written?');
        });
        result.written.push(written / ((performance.now() - started) / 1000 + 2));
        child.kill();
      }
      await sleep(1000);
    }
  }

  for (const [i, condition] of CONDITIONS.entries()) {
    const { times, telemetry, written } = results[i];
    const median = (values: number[]): number =>
      at(
        values.toSorted((a, b) => a - b),
        0.5
      );
    console.log(`\n${condition}${written.length ? `, writing ${rate(median(written)).trim()} metadata records/s` : ''}`);
    for (const [r, route] of routes.entries()) report(route, times[r]);
    const sorted = telemetry.toSorted((a, b) => a - b);
    console.log(
      `  telemetry into the car database: median ${rate(median(telemetry)).trim()} datapoints/s (${rate(sorted[0]).trim()} to ${rate(sorted.at(-1) ?? 0).trim()}, n ${sorted.length})`
    );
  }
  car.close();
};

// ---- live

/** Whether scylla stores every datapoint published to it over Zenoh, whatever else it is doing */
const live = async (rounds: number, zenohConf: string): Promise<void> => {
  const car = openSql(process.env.DATABASE_URL);
  await must('POST', '/runs/new');
  const publisher = fileURLToPath(new URL('../target/release/examples/telemetry_load', import.meta.url));
  for (let round = 0; round < rounds; round++)
    for (let turn = 0; turn < CONDITIONS.length; turn++) {
      const condition = CONDITIONS[(round + turn) % CONDITIONS.length];
      const child = condition === 'no load' ? undefined : fork(fileURLToPath(import.meta.url), ['load', condition]);
      const topic = `Bench/Live/${Date.now()}`;
      const sent = await new Promise<string>((resolve) =>
        execFile(publisher, ['--zenoh-conf', zenohConf, '--topic', topic], (_, stdout) => resolve(stdout.trim()))
      );
      // scylla uploads what it has received every 10 seconds
      await sleep(13_000);
      child?.kill();
      const stored = await car.ask(`SELECT count(*) FROM data WHERE "dataTypeName" = '${topic}'`);
      console.log(`${condition.padEnd(21)} published ${sent}, stored ${stored}`);
      await sleep(1000);
    }
  car.close();
};

// ---- outage

const outage = async (container: string, how: string): Promise<void> => {
  const car = openSql(process.env.DATABASE_URL);
  const kind = KINDS['client-health'];
  await call('POST', '/metadata/outage/delete');
  await must('PUT', '/metadata/outage');
  const began = performance.now();
  const clock = (): string => `${((performance.now() - began) / 1000).toFixed(1).padStart(5)} s`;
  let running = true;
  let nextBatch = 0;
  let duplicates = 0;
  let lastStored = performance.now();
  let longestGap = 0;
  const statuses = new Map<string, number>();
  const writes: number[] = [];

  // a client that sends each batch until it is told it was stored
  const writer = async (): Promise<void> => {
    while (running) {
      const b = nextBatch++;
      const body = batchOf(kind, b * 200, (b + 1) * 200, 1, DAY_START_MS, rngFrom(b));
      for (let stored = false; !stored; ) {
        const started = performance.now();
        const { status, text } = await call('POST', '/metadata/outage', body).catch(() => ({ status: 0, text: '' }));
        writes.push(performance.now() - started);
        const key = status === 200 ? '200' : `${status} ${text.slice(0, 90)}`;
        statuses.set(key, (statuses.get(key) ?? 0) + 1);
        if (status === 200) {
          stored = true;
          duplicates += JSON.parse(text).duplicates;
          longestGap = Math.max(longestGap, performance.now() - lastStored);
          lastStored = performance.now();
        } else await sleep(250);
      }
      await sleep(20);
    }
  };
  const tracks: { status: number; took: number }[] = [];
  const tracksProbe = async (): Promise<void> => {
    while (running) {
      let status = 0;
      const took = await timed(async () => ({ status } = await call('PUT', '/tracks/edit/0/start', 'null')));
      tracks.push({ status, took });
      await sleep(100);
    }
  };
  const telemetry: number[] = [];
  const telemetryProbe = async (): Promise<void> => {
    while (running) telemetry.push(await telemetryRate(car));
  };

  const work = [...Array.from({ length: WRITERS }, writer), tracksProbe(), telemetryProbe()];
  const docker = (...args: string[]) => {
    console.log(`${clock()}  docker ${args.join(' ')}`);
    // not awaited by the loop above: spawned, so the requests go on meanwhile
    return new Promise((resolve) => spawn('docker', args, { stdio: 'ignore' }).on('exit', resolve));
  };
  await sleep(5000);
  if (how === 'restart') await docker('restart', container);
  else {
    await docker(how, container);
    await sleep(10_000);
    await docker('start', container);
  }
  console.log(`${clock()}  the database is back`);
  await sleep(10_000);
  running = false;
  await Promise.all(work);
  car.close();

  const argos = process.env.ARGOS_DATABASE_URL ?? '';
  const query = `SELECT count(*) FROM metadata m JOIN metadata_kind k ON k.id = m."kindId" WHERE k.name = 'outage'`;
  const stored = Number(execFileSync('psql', ['-qAtX', argos, '-c', query]).toString());
  console.log(
    `\nrecords sent ${nextBatch * 200}, in the database ${stored}, sent again after they were stored ${duplicates}`
  );
  console.log(`longest time with nothing stored ${(longestGap / 1000).toFixed(1)} s`);
  for (const [status, count] of statuses) console.log(`  ${String(count).padStart(5)}  ${status}`);
  report('metadata writes', writes);
  for (const status of new Set(tracks.map((probe) => probe.status)))
    report(
      `tracks answering ${status} (404 is a working database)`,
      tracks.filter((p) => p.status === status).map((p) => p.took)
    );
  console.log(`  telemetry: ${telemetry.map((value) => rate(value).trim()).join(' | ')} datapoints/s`);
};

const [command, ...args] = process.argv.slice(2);
if (command === 'volume') await volume(args.map(Number));
else if (command === 'impact') await impact(Number(args[0] ?? 6));
else if (command === 'live') await live(Number(args[0]), args[1]);
else if (command === 'outage') await outage(args[0], args[1]);
else if (command === 'load') await load(args[0]);
else
  console.log(
    'volume <multiples of a busy test day...> | impact <rounds> | live <rounds> <zenoh conf> | outage <container> <restart|stop|kill>'
  );
