import { TestBed } from '@angular/core/testing';
import { GRAPH_STORE } from './graph-store';
import { GraphSnapshot } from './graph-snapshot.utils';
import { memoryGraphStore } from './memory-graph-store.testing';
import { SavedGraphsService } from './saved-graphs.service';

const snapshot = (value: number): GraphSnapshot => ({
  source: 'Run #3',
  lines: [
    {
      topic: 'Speed',
      unit: 'm/s',
      index: 0,
      times: Float64Array.from([1_000, 2_000]),
      values: Float64Array.from([value, 2])
    }
  ]
});

describe('SavedGraphsService', () => {
  let service: SavedGraphsService;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [{ provide: GRAPH_STORE, useValue: memoryGraphStore() }] });
    service = TestBed.inject(SavedGraphsService);
  });

  const openNew = async (name: string) => service.openGraph((await service.save(name, snapshot(1))).id);

  it('lists a graph once saved, and opens it with what was saved', async () => {
    const { id } = await service.save('Accel', snapshot(12.5));

    expect(service.saved().map(({ name }) => name)).toEqual(['Accel']);
    expect(service.open()).toEqual([]);

    const { name, reader } = await service.openGraph(id);

    expect(name).toBe('Accel');
    expect(reader.header.source).toBe('Run #3');
    const [line] = reader.lines({ min: 1_000, max: 2_000, width: 100 });
    expect(Array.from(line.values)).toEqual([12.5, 2]);
  });

  it('opens several at once, in order, each in its own color, and one asked for twice only once', async () => {
    const { id } = await service.save('A', snapshot(1));
    await Promise.all([service.openGraph(id), service.openGraph(id)]);
    await service.openGraph(id);
    await openNew('B');
    await openNew('C');

    expect(service.open().map(({ name }) => name)).toEqual(['A', 'B', 'C']);
    expect(new Set(service.open().map(({ color }) => color)).size).toBe(3);
  });

  it('gives a closed graph’s color to the next one opened, and leaves the others’ alone', async () => {
    const a = await openNew('A');
    const b = await openNew('B');

    service.closeGraph(a.id);
    const c = await openNew('C');

    expect(service.open().map(({ name }) => name)).toEqual(['B', 'C']);
    expect(service.open()[0].color).toBe(b.color);
    expect(c.color).toBe(a.color);
  });

  it('hides an open graph and shows it again, in its place', async () => {
    const a = await openNew('A');
    await openNew('B');

    service.toggleHidden(a.id);
    expect(service.open().map(({ name, hidden }) => [name, hidden])).toEqual([
      ['A', true],
      ['B', false]
    ]);

    service.toggleHidden(a.id);
    expect(service.open()[0].hidden).toBe(false);
  });

  it('closes a graph that is deleted', async () => {
    const { id } = await openNew('A');

    await service.delete(id);

    expect(service.open()).toEqual([]);
    expect(service.saved()).toEqual([]);
    await expect(service.openGraph(id)).rejects.toThrow('deleted');
  });

  it('imports an exported file as it was', async () => {
    const { id, savedAt } = await service.save('Accel', snapshot(12.5));
    const file = await service.file(id);

    const imported = await service.importFile(file);

    expect(imported).toMatchObject({ name: 'Accel', savedAt, bytes: file.size });
    expect(imported!.id).not.toBe(id);
  });

  it("imports a graph that #861's branch exported as JSON", async () => {
    const graph = { version: 1, source: 'Run #9', series: [{ topic: 'Speed', unit: 'm/s', lines: [[[1000, 12.5]]] }] };

    const imported = await service.importFile(new Blob([JSON.stringify({ name: 'Old', savedAt: 5, graph })]));
    const { reader } = await service.openGraph(imported!.id);

    expect(reader.header).toMatchObject({ name: 'Old', source: 'Run #9', start: 1000 });
  });

  it('refuses a file that is not a saved graph, or is cut short', async () => {
    const { id } = await service.save('Accel', snapshot(1));
    const file = await service.file(id);

    expect(await service.importFile(new Blob(['nope']))).toBeNull();
    expect(await service.importFile(file.slice(0, file.size - 1))).toBeNull();
    expect(service.saved().length).toBe(1);
  });
});
