import { TestBed } from '@angular/core/testing';
import { ToastService } from 'src/ui/toast/toast.service';
import { CHUNK_POINTS, toPoints } from './graph-levels.utils';
import { fakeIndexedDb } from './indexed-db.testing';
import { GraphToSave } from './saved-graph.utils';
import { SavedGraphsService } from './saved-graphs.service';

const T0 = 1_766_600_000_000;
/** `count` points at 100 Hz of each topic, starting at `start`. */
const run = (name: string, start: number, count: number, topics = ['BMS/Volts']): GraphToSave => ({
  name,
  source: name,
  lines: topics.map((topic) => ({
    topic,
    unit: 'V',
    index: 0,
    points: toPoints(Array.from({ length: count }, (_, i) => ({ x: start + i * 10, y: Math.sin(i / 50) * 10 })))
  }))
});

describe('SavedGraphsService', () => {
  let disk: ReturnType<typeof fakeIndexedDb>;
  let service: SavedGraphsService;
  const toasts = () =>
    TestBed.inject(ToastService)
      .toasts()
      .map(({ summary, detail }) => `${summary}: ${detail}`);

  const create = () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [SavedGraphsService] });
    service = TestBed.inject(SavedGraphsService);
  };
  beforeEach(() => {
    disk = fakeIndexedDb();
    vi.stubGlobal('indexedDB', disk.indexedDB);
    vi.stubGlobal('IDBKeyRange', disk.IDBKeyRange);
    sessionStorage.clear();
    create();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    sessionStorage.clear();
  });

  /** Saves graphs and returns their ids. */
  async function saved(...graphs: GraphToSave[]): Promise<number[]> {
    for (const graph of graphs) await service.save(graph);
    return graphs.map(({ name }) => service.graphs().find((g) => g.name === name)!.id);
  }
  /** Draws every line for a view until nothing more is read, as the graph does, and returns the points of the last draw. */
  async function draw(min: number, max: number) {
    for (;;) {
      const lines = service.lines();
      const drawn = lines.map((line) => line.points({ min, max, width: 1_000, canvasWidth: 1_000 }));
      if (drawn.every(({ complete }) => complete)) return drawn.map(({ points }) => points);
      await vi.waitFor(() => expect(service.lines()).not.toBe(lines));
    }
  }

  it('draws an open graph from disk, every point as saved once zoomed in', async () => {
    const [id] = await saved(run('Run #1', T0, 20_000));
    await service.openGraphs([id]);

    const [points] = await draw(T0 + 50_000, T0 + 51_000);

    expect(points).toEqual(
      Array.from({ length: 103 }, (_, i) => ({ x: T0 + (4_999 + i) * 10, y: Math.sin((4_999 + i) / 50) * 10 }))
    );
  });

  it('holds a small part of five open graphs in memory, whatever is on screen', async () => {
    const topics = ['A', 'B', 'C'];
    const ids = await saved(...[1, 2, 3, 4, 5].map((n) => run(`Run #${n}`, T0 * n, 60_000, topics)));
    await service.openGraphs(ids);
    const whole = 5 * 3 * 60_000 * 16;

    const { min, max } = service.window()!;
    await draw(min, max);
    expect(service.heldBytes()).toBeLessThan(whole / 4);
    await draw(min + 100_000, min + 110_000);
    expect(service.heldBytes()).toBeLessThan(whole / 4);
  });

  it('starts Runs from different days together, and shows them at their own times when asked', async () => {
    const day = 86_400_000;
    const [first, second] = await saved(run('Run #1', T0, 6_001), run('Run #2', T0 + day, 3_001));
    await service.openGraphs([first, second]);

    expect(service.window()).toEqual({ min: T0, max: T0 + 60_000 });
    const lined = await draw(T0, T0 + 1_000);
    expect(lined.map((points) => points[0].x)).toEqual([T0, T0]);

    service.liningUp.set(false);

    expect(service.window()).toEqual({ min: T0, max: T0 + day + 30_000 });
  });

  it('lines open graphs up with the data on screen', async () => {
    const [id] = await saved(run('Run #1', T0, 6_001));
    await service.openGraphs([id]);

    service.onScreen.set({ min: T0 + 500_000, max: T0 + 900_000 });

    expect(service.window()).toEqual({ min: T0 + 500_000, max: T0 + 900_000 });
    expect((await draw(T0 + 500_000, T0 + 501_000))[0][0].x).toBe(T0 + 500_000);
  });

  it('lets go of a closed graph', async () => {
    const [id] = await saved(run('Run #1', T0, 60_000));
    await service.openGraphs([id]);
    await draw(T0, T0 + 600_000);
    expect(service.heldBytes()).toBeGreaterThan(0);

    service.closeGraph(id);

    expect(service.heldBytes()).toBe(0);
    expect(service.lines()).toEqual([]);
    expect(service.window()).toBeUndefined();
  });

  it('opens the same graphs again after a reload of the tab', async () => {
    const [, second] = await saved(run('Run #1', T0, 10), run('Run #2', T0, 10));
    await service.openGraphs([second]);

    create();
    await service.restore();

    expect(service.open().map(({ graph }) => graph.name)).toEqual(['Run #2']);
  });

  it('opens a graph once, however often it is asked to before it has', async () => {
    const [id] = await saved(run('Run #1', T0, 10));

    await Promise.all([service.openGraphs([id]), service.openGraphs([id])]);

    expect(service.open().length).toBe(1);
  });

  it('gives several graphs a color each, one alone its topics own', async () => {
    const ids = await saved(run('Run #1', T0, 10), run('Run #2', T0, 10));
    await service.openGraphs([ids[0]]);
    expect(service.lines()[0].look?.color).toBeUndefined();

    await service.openGraphs([ids[1]]);
    const colors = service.lines().map(({ look }) => look?.color);
    expect(new Set(colors).size).toBe(2);
    expect(colors).toEqual(service.open().map(({ graph }) => service.colorOf(graph.id)));

    service.coloringByGraph.set(false);
    expect(service.lines().map(({ look }) => look?.color)).toEqual([undefined, undefined]);
  });

  it('draws one chosen topic of every graph, and all of them again once no open graph has it', async () => {
    const [both, one] = await saved(run('Run #1', T0, 10, ['Speed', 'Volts']), run('Run #2', T0, 10, ['Volts']));
    await service.openGraphs([both, one]);
    expect(service.topics()).toEqual(['Speed', 'Volts']);

    service.topic.set('Speed');
    expect(service.lines().map(({ key }) => key)).toEqual(['Speed 0']);

    service.closeGraph(both);
    expect(service.lines().map(({ key }) => key)).toEqual(['Volts 0']);
  });

  it('draws a highlighted graph on top and stronger, and the rest fainter', async () => {
    const ids = await saved(run('Run #1', T0, 10), run('Run #2', T0, 10));
    await service.openGraphs(ids);

    service.toggleHighlight(ids[0]);

    const lines = service.lines();
    expect(lines.at(-1)!.id).toBe(`${ids[0]}/0`);
    expect(lines.at(-1)!.look!.width).toBeGreaterThan(1);
    expect(parseInt(lines[0].look!.alpha!, 16)).toBeLessThan(parseInt(lines[1].look!.alpha!, 16));
    service.closeGraph(ids[0]);
    expect(service.highlighted()).toBeUndefined();
  });

  it('says so when there is no room for a graph, and keeps the others', async () => {
    await saved(run('Run #1', T0, 10));
    disk.fillDiskAfter(2);

    expect(await service.save(run('Too big', T0, 5 * CHUNK_POINTS))).toBe(false);

    expect(service.graphs().map(({ name }) => name)).toEqual(['Run #1']);
    expect(toasts().at(-1)).toMatch(/^Save Failed: .*no room/);
  });

  it('closes a graph whose data the browser has cleared, and says so', async () => {
    const [id] = await saved(run('Run #1', T0, 60_000));
    await service.openGraphs([id]);

    disk.clearSiteData();
    service.lines()[0].points({ min: T0, max: T0 + 1_000, width: 1_000, canvasWidth: 1_000 });
    await vi.waitFor(() => expect(service.open()).toEqual([]));

    expect(service.graphs()).toEqual([]);
    expect(toasts().at(-1)).toMatch(/Run #1/);
  });

  it('deletes a graph, closing it first', async () => {
    const [id] = await saved(run('Run #1', T0, 10));
    await service.openGraphs([id]);
    const before = toasts().length;

    await service.remove(id);

    expect(service.open()).toEqual([]);
    expect(service.graphs()).toEqual([]);
    expect(toasts().length).toBe(before);
  });

  it('works without browser storage: nothing is saved, and the page is told', async () => {
    vi.stubGlobal('indexedDB', undefined);
    create();

    await service.restore();
    expect(service.unavailable()).toBe(true);
    expect(await service.save(run('Run #1', T0, 10))).toBe(false);
    expect(toasts().at(-1)).toMatch(/^Save Failed/);
  });
});
