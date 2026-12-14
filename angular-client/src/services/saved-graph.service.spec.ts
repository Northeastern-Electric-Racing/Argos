import { TestBed } from '@angular/core/testing';
import { GraphSnapshot } from 'src/utils/graph-link.utils';
import { MAX_SAVED_GRAPHS, SavedGraphService } from './saved-graph.service';

const STORAGE_KEY = 'argos.savedGraphs';

const snapshot: GraphSnapshot = { title: 'Run #12', savedAt: 1765700000000, series: [] };

describe('SavedGraphService', () => {
  let service: SavedGraphService;

  beforeEach(() => {
    localStorage.clear();
    service = TestBed.inject(SavedGraphService);
  });

  afterEach(() => localStorage.clear());

  it('keeps opened graphs in local storage, still compressed', () => {
    service.save(snapshot, 'abc');
    service.save({ ...snapshot, title: 'Run #13' }, 'def');

    expect(service.list()).toEqual([
      { title: 'Run #12', savedAt: snapshot.savedAt, encoded: 'abc' },
      { title: 'Run #13', savedAt: snapshot.savedAt, encoded: 'def' }
    ]);
  });

  it('does not store the same graph twice', () => {
    service.save(snapshot, 'abc');
    service.save(snapshot, 'abc');

    expect(service.list()).toHaveLength(1);
  });

  it(`keeps the newest ${MAX_SAVED_GRAPHS}, dropping the oldest`, () => {
    for (let i = 0; i <= MAX_SAVED_GRAPHS; i++) service.save({ ...snapshot, savedAt: i }, `g${i}`);

    const kept = service.list();
    expect(kept).toHaveLength(MAX_SAVED_GRAPHS);
    expect(kept[0].encoded).toBe('g1');
    expect(kept.at(-1)!.encoded).toBe(`g${MAX_SAVED_GRAPHS}`);
  });

  it('drops the oldest graphs while local storage is full, to keep the new one', () => {
    service.save({ ...snapshot, savedAt: 1 }, 'old');
    service.save({ ...snapshot, savedAt: 2 }, 'second');
    const { setItem } = Storage.prototype;
    // Full past two graphs
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (JSON.parse(value).length > 2) throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, key, value);
    });

    service.save({ ...snapshot, savedAt: 3 }, 'new');

    expect(service.list().map((g) => g.encoded)).toEqual(['second', 'new']);
  });

  it('throws when the new graph does not fit even alone', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });

    expect(() => service.save(snapshot, 'abc')).toThrow();
  });

  it('leaves out entries that are not saved graphs', () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([
        { title: 'Run #12', savedAt: 1, encoded: 'abc' },
        { title: 'Run #13', savedAt: '2', encoded: 'def' },
        { title: 'Run #14', savedAt: 3 },
        null,
        'abc'
      ])
    );

    expect(service.list()).toEqual([{ title: 'Run #12', savedAt: 1, encoded: 'abc' }]);
  });

  it('lists nothing when local storage holds something else', () => {
    localStorage.setItem(STORAGE_KEY, '{not json');
    expect(service.list()).toEqual([]);
    localStorage.setItem(STORAGE_KEY, '{"a":1}');
    expect(service.list()).toEqual([]);
  });
});
