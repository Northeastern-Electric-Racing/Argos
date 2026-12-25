type Key = number | (string | number)[];
type Records = Map<string, { key: Key; value: unknown }>;
type FakeStore = { keyPath?: string; nextKey: number; records: Records };

const compare = (a: Key, b: Key): number => {
  if (!Array.isArray(a) || !Array.isArray(b)) return Number(a) - Number(b);
  const i = a.findIndex((part, j) => part !== b[j]);
  return i < 0 ? a.length - b.length : a[i] < b[i] ? -1 : 1;
};

/**
 * The parts of IndexedDB the saved-graph store uses, for specs (jsdom has none): asynchronous requests, values copied in
 * and out, and transactions that finish once nothing is pending or put everything back when aborted.
 * bench/graph-storage-bench.mjs checks the store against a real browser's.
 */
export function fakeIndexedDb() {
  let stores = new Map<string, FakeStore>();
  let version = 0;
  let putsLeft = Infinity;
  const connections = new Set<{ onclose: (() => void) | null }>();

  const request = <T>(run: () => T) => {
    const req = { result: undefined as T, error: null as unknown, onsuccess: null, onerror: null } as {
      result: T;
      error: unknown;
      onsuccess: (() => void) | null;
      onerror: (() => void) | null;
    };
    return { req, run };
  };

  function transaction() {
    const before = structuredClone(stores);
    let pending = 0;
    let state: 'active' | 'finished' = 'active';
    const tx = {
      error: null as unknown,
      oncomplete: null as (() => void) | null,
      onabort: null as (() => void) | null,
      abort() {
        if (state === 'finished') throw new DOMException('Already finished', 'InvalidStateError');
        state = 'finished';
        stores = before;
        queueMicrotask(() => tx.onabort?.());
      },
      objectStore: (name: string) => objectStore(name)
    };
    const finishIfIdle = () =>
      setTimeout(() => {
        if (pending || state === 'finished') return;
        state = 'finished';
        tx.oncomplete?.();
      });
    const enqueue = <T>(work: () => T) => {
      if (state === 'finished') throw new DOMException('Not active', 'TransactionInactiveError');
      const { req, run } = request(work);
      pending++;
      setTimeout(() => {
        pending--;
        if (state === 'finished') return;
        try {
          req.result = run();
          req.onsuccess?.();
        } catch (error) {
          req.error = tx.error = error;
          req.onerror?.();
          tx.abort();
        }
        finishIfIdle();
      });
      return req;
    };
    const objectStore = (name: string) => {
      const store = () => stores.get(name)!;
      const write = (value: Record<string, unknown>, key?: Key) => {
        if (putsLeft-- <= 0) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
        const { keyPath, records } = store();
        const at = key ?? (value[keyPath!] as Key | undefined) ?? store().nextKey++;
        if (keyPath) value[keyPath] = at;
        records.set(JSON.stringify(at), { key: at, value });
        return at;
      };
      // Copied when called, as IndexedDB does: a value that can't be copied throws here, not in the request
      const put = (value: Record<string, unknown>, key?: Key) => {
        const copy = structuredClone(value);
        return enqueue(() => write(copy, key));
      };
      const inRange = (range?: { lower: Key; upper: Key }) =>
        [...store().records.values()]
          .filter(({ key }) => !range || (compare(key, range.lower) >= 0 && compare(key, range.upper) <= 0))
          .sort((a, b) => compare(a.key, b.key));
      return {
        add: put,
        put,
        getAll: (range?: { lower: Key; upper: Key }) =>
          enqueue(() => inRange(range).map(({ value }) => structuredClone(value))),
        delete: (query: Key | { lower: Key; upper: Key }) =>
          enqueue(() => {
            const keys =
              typeof query === 'object' && 'lower' in query ? inRange(query).map(({ key }) => key) : [query as Key];
            keys.forEach((key) => store().records.delete(JSON.stringify(key)));
          })
      };
    };
    finishIfIdle();
    return tx;
  }

  const indexedDB = {
    open(_name: string, wanted: number) {
      const db = {
        onclose: null as (() => void) | null,
        onversionchange: null,
        createObjectStore: (name: string, { keyPath }: { keyPath?: string } = {}) =>
          stores.set(name, { keyPath, nextKey: 1, records: new Map() }),
        transaction,
        close: () => connections.delete(db)
      };
      const req = { result: db, onupgradeneeded: null, onsuccess: null } as {
        result: typeof db;
        onupgradeneeded: (() => void) | null;
        onsuccess: (() => void) | null;
      };
      setTimeout(() => {
        if (version < wanted) {
          version = wanted;
          req.onupgradeneeded?.();
        }
        connections.add(db);
        req.onsuccess?.();
      });
      return req;
    }
  };

  return {
    indexedDB: indexedDB as unknown as IDBFactory,
    IDBKeyRange: { bound: (lower: Key, upper: Key) => ({ lower, upper }) } as unknown as typeof IDBKeyRange,
    /** The next writes fail as they do on a full disk, once `count` more have gone through. */
    fillDiskAfter: (count: number) => (putsLeft = count),
    /** How many records a store holds. */
    count: (store: string) => stores.get(store)?.records.size ?? 0,
    /** Empties everything and drops the connections, as clearing the site's data does. */
    clearSiteData: () => {
      stores = new Map();
      version = 0;
      connections.forEach((db) => db.onclose?.());
      connections.clear();
    }
  };
}
