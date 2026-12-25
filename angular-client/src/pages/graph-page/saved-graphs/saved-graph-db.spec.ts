import { buildLevels, CHUNK_POINTS, toPoints } from './graph-levels.utils';
import { fakeIndexedDb } from './indexed-db.testing';
import { createSavedGraphDb, SavedGraphDb } from './saved-graph-db';
import { GraphToSave } from './saved-graph.utils';

const line = (topic: string, count: number, start = 1_766_600_000_000) => ({
  topic,
  unit: 'V',
  index: 0,
  points: toPoints(Array.from({ length: count }, (_, i) => ({ x: start + i * 10, y: Math.sin(i) * 50 + 0.1 })))
});
const graph = (name: string, ...lines: GraphToSave['lines']): GraphToSave => ({ name, source: 'Run #3', lines });

describe('saved-graph db', () => {
  let disk: ReturnType<typeof fakeIndexedDb>;
  let db: SavedGraphDb;

  beforeEach(() => {
    disk = fakeIndexedDb();
    vi.stubGlobal('indexedDB', disk.indexedDB);
    vi.stubGlobal('IDBKeyRange', disk.IDBKeyRange);
    db = createSavedGraphDb();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('lists what it saved, newest first, with what the list shows', async () => {
    const run = line('BMS/Volts', 5_000);
    await db.add(graph('First', line('A', 2)));
    await db.add(graph('Second', run, line('B', 1, 1_766_600_100_000)));

    const [second, first] = await db.list();

    expect([second.name, first.name]).toEqual(['Second', 'First']);
    expect(second).toMatchObject({
      source: 'Run #3',
      points: 5_001,
      startMs: 1_766_600_000_000,
      endMs: 1_766_600_100_000
    });
    expect(second.lines.map(({ topic, unit, index }) => [topic, unit, index])).toEqual([
      ['BMS/Volts', 'V', 0],
      ['B', 'V', 0]
    ]);
    // 16 bytes for each saved point, and for each point of the coarser levels
    const stored = [...buildLevels(run.points), run.points.times.subarray(0, 1)].reduce(
      (sum, level) => sum + ('times' in level ? level.times.length : level.length),
      0
    );
    expect(second.bytes).toBe(stored * 16);
  });

  it('gives back every saved point exactly, for the whole graph and for a run of chunks', async () => {
    const saved = line('BMS/Volts', 3 * CHUNK_POINTS + 7);
    const { id } = await db.add(graph('Run', saved));

    const [whole] = await db.readLines((await db.list())[0]);
    expect(whole.points).toEqual(saved.points);

    const [chunks] = await db.read([{ graphId: id, line: 0, level: 0, from: 1, to: 2 }]);
    expect(chunks.map(({ times }) => times.length)).toEqual([CHUNK_POINTS, CHUNK_POINTS]);
    for (const part of ['times', 'values'] as const) {
      expect([...chunks[1][part]]).toEqual([...saved.points[part].subarray(2 * CHUNK_POINTS, 3 * CHUNK_POINTS)]);
    }
  });

  it('keeps nothing of a graph it had no room for, and says why', async () => {
    await db.add(graph('Fits', line('A', 2)));
    const chunks = disk.count('chunks');
    disk.fillDiskAfter(3);

    await expect(db.add(graph('Too big', line('A', 5 * CHUNK_POINTS)))).rejects.toMatchObject({
      name: 'QuotaExceededError'
    });

    expect((await db.list()).map(({ name }) => name)).toEqual(['Fits']);
    expect(disk.count('chunks')).toBe(chunks);
  });

  it('keeps nothing of a graph that fails part-way for any other reason', async () => {
    const uncloneable = { ...line('B', 2), unit: (() => 'V') as unknown as string };

    await expect(db.add(graph('Broken', line('A', 5_000), uncloneable))).rejects.toThrow();

    expect(await db.list()).toEqual([]);
    expect(disk.count('chunks')).toBe(0);
  });

  it('deletes a graph and all its points, and no others', async () => {
    const { id } = await db.add(graph('Old', line('A', 5_000)));
    await db.add(graph('Kept', line('A', 2)));

    await db.remove(id);

    expect((await db.list()).map(({ name }) => name)).toEqual(['Kept']);
    expect(disk.count('chunks')).toBe(1);
  });

  it('fails a read of points that are gone, rather than returning fewer', async () => {
    const { id } = await db.add(graph('Run', line('A', 5_000)));
    await db.remove(id);

    await expect(db.read([{ graphId: id, line: 0, level: 0, from: 0, to: 1 }])).rejects.toThrow(/no longer on this browser/);
  });

  it('opens a new connection after the browser dropped the last, as when site data is cleared', async () => {
    await db.add(graph('Run', line('A', 2)));

    disk.clearSiteData();

    expect(await db.list()).toEqual([]);
    await db.add(graph('Again', line('A', 2)));
    expect((await db.list()).map(({ name }) => name)).toEqual(['Again']);
  });
});
