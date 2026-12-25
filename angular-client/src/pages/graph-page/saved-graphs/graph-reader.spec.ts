import { GraphLine, writeGraphFile } from './graph-file.utils';
import { blobSource, GraphReader, openGraphFile } from './graph-reader';

const INFO = { name: 'Accel', savedAt: 1_712_345_999_000, source: 'Run #3' };
const START = 1_712_345_678_901;
const WIDTH = 1000;

const line = (topic: string, times: number[], values: number[], index = 0): GraphLine => ({
  topic,
  unit: 'V',
  index,
  times: Float64Array.from(times),
  values: Float64Array.from(values)
});

/** A noisy line at 100 Hz with a jittered clock, in hundredths as a sensor reports it. */
function noisy(topic: string, count: number, seed = 1): GraphLine {
  let random = seed;
  const next = () => (random = (random * 48_271) % 2_147_483_647) / 2_147_483_647;
  let time = START;
  const times: number[] = [];
  const values: number[] = [];
  for (let i = 0; i < count; i++) {
    times.push(time);
    values.push(Math.round(100 * (50 * Math.sin(i / 900) + 8 * next())) / 100);
    time += 8 + Math.floor(5 * next());
  }
  return line(topic, times, values);
}

/** Opens a graph from its file, counting the bytes read. */
async function open(lines: GraphLine[]) {
  const file = await writeGraphFile(INFO, lines);
  const reads: { start: number; end: number }[] = [];
  const reader = await openGraphFile((start, end) => {
    reads.push({ start, end });
    return blobSource(file)(start, end);
  });
  return { file, reader, reads, bytesRead: () => reads.reduce((sum, { start, end }) => sum + end - start, 0) };
}

/** What the reader has for a view once it has loaded all the view needs. */
async function detail(reader: GraphReader, view: { min: number; max: number; width?: number }) {
  reader.lines({ width: WIDTH, ...view });
  await reader.settled();
  return reader.lines({ width: WIDTH, ...view });
}

const pairs = ({ times, values }: { times: Float64Array; values: Float64Array }) =>
  Array.from(times, (time, i) => `${time} ${values[i]}`);

describe('saved graph file', () => {
  it('opens with what it was saved as', async () => {
    const { reader } = await open([line('Speed', [START, START + 10], [1, 2]), line('Accel', [START + 5], [3], 1)]);

    expect(reader.header).toMatchObject({ ...INFO, start: START, end: START + 10 });
    expect(reader.header.lines.map(({ topic, unit, index }) => [topic, unit, index])).toEqual([
      ['Speed', 'V', 0],
      ['Accel', 'V', 1]
    ]);
  });

  it('gives back every sample as saved, zoomed in anywhere', async () => {
    const saved = noisy('Speed', 60_000);
    const { reader } = await open([saved]);

    for (const from of [0, 17_345, 59_900]) {
      const min = saved.times[from];
      const max = min + 1_000;
      const [shown] = await detail(reader, { min, max });

      const inView = pairs(saved).filter((_, i) => saved.times[i] >= min && saved.times[i] <= max);
      expect(shown.whole).toBe(true);
      expect(pairs(shown).filter((_, i) => shown.times[i] >= min && shown.times[i] <= max)).toEqual(inView);
    }
  });

  it('gives back the whole graph, read a zoomed-in view at a time', async () => {
    const saved = noisy('Speed', 20_000);
    const { reader } = await open([saved]);
    const seen = new Map<number, number>();
    const end = saved.times.at(-1)!;

    for (let min = START; min <= end; min += 5_000) {
      const [shown] = await detail(reader, { min, max: min + 5_000 });
      shown.times.forEach((time, i) => seen.set(time, shown.values[i]));
    }

    expect(Array.from(seen.keys())).toEqual(Array.from(saved.times));
    expect(Array.from(seen.values())).toEqual(Array.from(saved.values));
  });

  it('gives a zoomed-out view a thinned copy: only saved samples, with every peak, in time order', async () => {
    const saved = noisy('Speed', 120_000);
    const { reader } = await open([saved]);

    const [shown] = await detail(reader, { min: START, max: saved.times.at(-1)! });

    expect(shown.whole).toBe(false);
    expect(shown.times.length).toBeLessThan(16 * WIDTH);
    const all = new Set(pairs(saved));
    expect(pairs(shown).every((pair) => all.has(pair))).toBe(true);
    expect([shown.values.slice().sort()[0], shown.values.slice().sort().at(-1)]).toEqual([
      saved.values.slice().sort()[0],
      saved.values.slice().sort().at(-1)
    ]);
    expect(shown.times.every((time, i) => i === 0 || time > shown.times[i - 1])).toBe(true);
    expect(shown.times[0]).toBe(saved.times[0]);
    expect(shown.times.at(-1)).toBe(saved.times.at(-1));
  });

  it("keeps each pixel column's peaks, to within a column, at every zoom", async () => {
    const saved = noisy('Speed', 120_000);
    const { reader } = await open([saved]);
    const end = saved.times.at(-1)!;

    for (const span of [end - START, 500_000, 128_001, 60_000]) {
      const min = START + (end - START - span) / 2;
      const [shown] = await detail(reader, { min, max: min + span });
      const columnMs = span / WIDTH;
      // For the peak of every 50th column, a drawn sample as high within a column's width of it
      for (let column = 0; column < WIDTH; column += 50) {
        let peak = -1;
        saved.times.forEach((time, i) => {
          if (Math.floor((time - min) / columnMs) === column && !(saved.values[i] <= saved.values[peak])) peak = i;
        });
        const near = shown.values.filter((_, i) => Math.abs(shown.times[i] - saved.times[peak]) <= columnMs);
        expect(Math.max(...near)).toBeGreaterThanOrEqual(saved.values[peak]);
      }
    }
  });

  it('has the sample either side of a view, across a gap, so lines run on past its edges', async () => {
    const early = Array.from({ length: 3_000 }, (_, i) => START + i * 10);
    const late = early.map((time) => time + 3_600_000);
    const saved = line(
      'Speed',
      [...early, ...late],
      [...early, ...late].map((_, i) => i)
    );
    const { reader } = await open([saved]);

    const [shown] = await detail(reader, { min: START + 100_000, max: START + 101_000 });

    expect(shown.times).toContain(early.at(-1));
    expect(shown.times).toContain(late[0]);
  });

  it('keeps samples in the order given at the same time, and sorts any out of order', async () => {
    const { reader } = await open([line('Speed', [START + 20, START, START + 10, START + 10], [4, 1, 2, 3])]);

    const [shown] = await detail(reader, { min: START, max: START + 20 });

    expect(pairs(shown)).toEqual([`${START} 1`, `${START + 10} 2`, `${START + 10} 3`, `${START + 20} 4`]);
  });

  it('opens a line with no samples, or one', async () => {
    const { reader } = await open([line('Empty', [], []), line('Lone', [START], [7])]);

    const shown = await detail(reader, { min: START - 1_000, max: START + 1_000 });

    expect(shown.map(({ topic, times }) => [topic, times.length])).toEqual([
      ['Empty', 0],
      ['Lone', 1]
    ]);
  });

  it('opens a graph with no samples at all', async () => {
    const { reader } = await open([line('Empty', [], [])]);

    expect([reader.header.start, reader.header.end]).toEqual([0, 0]);
    expect((await detail(reader, { min: 0, max: 1_000 })).map(({ times }) => times.length)).toEqual([0]);
  });

  it('adds under two thirds to the file for its copies', async () => {
    const { reader } = await open([noisy('Speed', 120_000)]);
    const bytes = reader.header.lines[0].levels.map(({ tiles }) => tiles.reduce((sum, tile) => sum + tile.bytes, 0));

    const [every, ...copies] = bytes;
    expect(copies.length).toBeGreaterThan(2);
    expect(copies.reduce((sum, n) => sum + n) / every).toBeLessThan(2 / 3);
  });
});

describe('loading only what a view needs', () => {
  it('opens a long graph from a small part of its file', async () => {
    const { file, reader, bytesRead } = await open([noisy('Speed', 120_000), noisy('Volts', 120_000, 7)]);

    await detail(reader, { min: reader.header.start, max: reader.header.end });

    expect(bytesRead()).toBeLessThan(file.size / 4);
  });

  it("reads a view's tiles of every line in one go", async () => {
    const { reader, reads } = await open([noisy('Speed', 120_000), noisy('Volts', 120_000, 7)]);
    reads.length = 0;

    await detail(reader, { min: START + 300_000, max: START + 310_000 });

    expect(reads.length).toBe(1);
  });

  it('reads nothing more for a view it has loaded, or one inside it at the same level', async () => {
    const { reader, reads } = await open([noisy('Speed', 120_000)]);
    await detail(reader, { min: START + 300_000, max: START + 310_000 });
    reads.length = 0;

    await detail(reader, { min: START + 300_000, max: START + 310_000 });
    await detail(reader, { min: START + 302_000, max: START + 303_000 });

    expect(reads.length).toBe(0);
  });

  it('leaves out the lines that are not wanted, and reads nothing for them', async () => {
    const { reader, bytesRead } = await open([noisy('Speed', 120_000), noisy('Volts', 120_000, 7)]);
    const before = bytesRead();
    const view = { min: START, max: START + 10_000, width: WIDTH };

    reader.lines(view, (topic) => topic === 'Volts');
    await reader.settled();
    const one = bytesRead() - before;
    reader.lines(view);
    await reader.settled();

    expect(reader.lines(view, (topic) => topic === 'Volts').map(({ topic }) => topic)).toEqual(['Volts']);
    expect(bytesRead() - before).toBeGreaterThan(1.5 * one);
  });

  it('has a coarser line to draw at once for a view still loading, then says when its detail is in', async () => {
    const saved = noisy('Speed', 120_000);
    const { reader } = await open([saved]);
    const view = { min: START + 300_000, max: START + 310_000, width: WIDTH };
    const before = reader.version();

    const [early] = reader.lines(view);

    expect(early.whole).toBe(false);
    expect(early.times.length).toBeGreaterThan(0);
    expect(reader.loading()).toBe(true);
    await reader.settled();
    expect(reader.version()).toBeGreaterThan(before);
    expect(reader.loading()).toBe(false);
    expect(reader.lines(view)[0].whole).toBe(true);
  });

  it('keeps the detail it has while a pan loads the rest', async () => {
    const { reader } = await open([noisy('Speed', 120_000)]);
    const view = { min: START + 300_000, max: START + 340_000, width: WIDTH };
    const [loaded] = await detail(reader, view);

    const [panned] = reader.lines({ ...view, min: view.min + 20_000, max: view.max + 20_000 });

    const kept = (from: Float64Array) => from.filter((t) => t >= view.min + 20_000 && t < view.max - 20_000);
    expect(kept(panned.times)).toEqual(kept(loaded.times));
  });

  it('skips the views passed through while a read is under way', async () => {
    const { reader, reads } = await open([noisy('Speed', 120_000)]);
    reads.length = 0;

    for (let i = 0; i < 20; i++) reader.lines({ min: START + i * 50_000, max: START + i * 50_000 + 5_000, width: WIDTH });
    await reader.settled();

    expect(reads.length).toBe(2);
    const last = { min: START + 19 * 50_000, max: START + 19 * 50_000 + 5_000, width: WIDTH };
    expect(reader.lines(last)[0].whole).toBe(true);
  });

  it('holds no more than a view and a little over, however much is looked at', async () => {
    const { reader, file } = await open(Array.from({ length: 6 }, (_, i) => noisy(`T${i}`, 120_000, i + 1)));

    for (let min = START; min < reader.header.end; min += 60_000) await detail(reader, { min, max: min + 60_000 });

    expect(file.size).toBeGreaterThan(3_000_000);
    expect(reader.bytesHeld()).toBeLessThan(2_000_000);
  });

  it('reports a read that fails, keeps the coarse line, and tries again for the next view', async () => {
    const file = await writeGraphFile(INFO, [noisy('Speed', 120_000)]);
    let failing = false;
    let reads = 0;
    const reader = await openGraphFile((start, end) => {
      reads++;
      return failing ? Promise.reject(new Error('gone')) : blobSource(file)(start, end);
    });
    failing = true;
    const view = { min: START, max: START + 5_000, width: WIDTH };

    const [shown] = await detail(reader, view);
    const readsAfterFailure = reads;
    await detail(reader, view);

    expect(reader.failed()).toBe(true);
    expect(shown.times.length).toBeGreaterThan(0);
    expect(reads).toBe(readsAfterFailure);

    failing = false;
    const [next] = await detail(reader, { ...view, max: START + 5_001 });
    expect(reader.failed()).toBe(false);
    expect(next.whole).toBe(true);
  });
});

describe('opening something else', () => {
  it.each([
    ['another file', new Blob(['{"name":"Accel"}  and more text'])],
    ['an empty file', new Blob([])]
  ])('refuses %s', async (_, blob) => {
    await expect(openGraphFile(blobSource(blob))).rejects.toThrow('Not a saved graph');
  });

  it('refuses a file cut short', async () => {
    const file = await writeGraphFile(INFO, [noisy('Speed', 20_000)]);

    await expect(openGraphFile(blobSource(file.slice(0, 500)))).rejects.toThrow('Not a saved graph');
  });
});
