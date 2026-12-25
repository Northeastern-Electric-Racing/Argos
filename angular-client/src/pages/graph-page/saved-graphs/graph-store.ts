import { InjectionToken } from '@angular/core';

/** A saved graph as listed, without its data. */
export type SavedGraphSummary = {
  id: number;
  name: string;
  /** When it was saved, in epoch ms. */
  savedAt: number;
  /** Its file's size. */
  bytes: number;
};

/** Where saved graphs' files are kept (see writeGraphFile). */
export type GraphStore = {
  /** Every saved graph, newest first. */
  list(): Promise<SavedGraphSummary[]>;
  add(graph: { name: string; savedAt: number; file: Blob }): Promise<SavedGraphSummary>;
  /** A graph's file, which reads its parts from disk as they're asked for; undefined once deleted. */
  file(id: number): Promise<Blob | undefined>;
  delete(id: number): Promise<void>;
};

type Row = { id: number; name: string; savedAt: number; file: Blob };

const settled = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Storage failed'));
  });

const summaryOf = ({ id, name, savedAt, file }: Row): SavedGraphSummary => ({ id, name, savedAt, bytes: file.size });

/**
 * Keeps saved graphs in this browser, in IndexedDB, which hands a file back without reading it. It stands in for
 * scylla-server, which could serve the same files from argos-db to HTTP range requests.
 */
export function browserGraphStore(database = 'argos-saved-graphs'): GraphStore {
  const TABLE = 'graphs';
  let opened: Promise<IDBDatabase> | undefined;

  function open(): Promise<IDBDatabase> {
    const request = indexedDB.open(database, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(TABLE, { keyPath: 'id', autoIncrement: true });
    return settled(request);
  }

  /** Runs one request, resolving once its transaction is on disk, so a list right after a save has it. */
  async function run<T>(mode: IDBTransactionMode, ask: (table: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const transaction = (await (opened ??= open())).transaction(TABLE, mode);
    const done = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error('Storage failed'));
    });
    const [result] = await Promise.all([settled(ask(transaction.objectStore(TABLE))), done]);
    return result;
  }

  return {
    async list() {
      const rows = await run<Row[]>('readonly', (table) => table.getAll());
      return rows.map(summaryOf).sort((a, b) => b.savedAt - a.savedAt || b.id - a.id);
    },
    async add(graph) {
      const id = await run('readwrite', (table) => table.add(graph));
      return summaryOf({ ...graph, id: id as number });
    },
    async file(id) {
      return (await run<Row | undefined>('readonly', (table) => table.get(id)))?.file;
    },
    async delete(id) {
      await run('readwrite', (table) => table.delete(id));
    }
  };
}

export const GRAPH_STORE = new InjectionToken<GraphStore>('GRAPH_STORE', {
  providedIn: 'root',
  factory: () => browserGraphStore()
});
