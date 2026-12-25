import { buildLevels, CHUNK_POINTS, chunkStarts, Points } from './graph-levels.utils';
import { GraphLine, GraphToSave } from './saved-graph.utils';

/** What is known of a stored line without reading its points: the first time of each chunk, for every level. */
export type StoredLine = Pick<GraphLine, 'topic' | 'unit' | 'index'> & { levels: Float64Array[] };

/** A graph as listed: everything about it but its points. */
export type StoredGraph = {
  id: number;
  name: string;
  source: string;
  savedAt: number;
  startMs: number;
  endMs: number;
  /** Points saved, not counting the coarser levels. */
  points: number;
  /** What its points and coarser levels take on disk, before the browser's own overhead. */
  bytes: number;
  lines: StoredLine[];
};

/** Chunks `from` to `to` (both included) of one level of a line. */
export type ChunkRange = { graphId: number; line: number; level: number; from: number; to: number };

export type SavedGraphDb = {
  /** Every saved graph, newest first. */
  list(): Promise<StoredGraph[]>;
  /** Saves a graph whole, or, when it fails (a full disk, a closed tab), not at all. */
  add(graph: GraphToSave): Promise<StoredGraph>;
  remove(id: number): Promise<void>;
  /** Reads the chunks of each range; fails if any is gone. */
  read(ranges: readonly ChunkRange[]): Promise<Points[][]>;
  /** Reads a graph's saved points, all of them: for exporting it. */
  readLines(graph: StoredGraph): Promise<GraphLine[]>;
};

const DB_NAME = 'argos-saved-graphs';
const BYTES_PER_POINT = 2 * Float64Array.BYTES_PER_ELEMENT;

const result = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const finished = (tx: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new DOMException('The save was interrupted.', 'AbortError'));
  });

/** One record: a chunk's times, then its values. */
const packChunk = ({ times, values }: Points, chunk: number): Float64Array => {
  const [from, to] = [chunk * CHUNK_POINTS, Math.min((chunk + 1) * CHUNK_POINTS, times.length)];
  const packed = new Float64Array(2 * (to - from));
  packed.set(times.subarray(from, to));
  packed.set(values.subarray(from, to), to - from);
  return packed;
};

const unpackChunk = (packed: Float64Array): Points => ({
  times: packed.subarray(0, packed.length / 2),
  values: packed.subarray(packed.length / 2)
});

const chunkRange = ({ graphId, line, level, from, to }: ChunkRange) =>
  IDBKeyRange.bound([graphId, line, level, from], [graphId, line, level, to]);

/**
 * Saved graphs in this browser's IndexedDB: a record per graph for the list, and its points as raw 64-bit numbers in
 * chunks, so a view reads only the chunks it shows. IndexedDB rather than the origin private file system, which
 * browsers only give https and localhost pages; Argos is also served over plain http.
 */
export function createSavedGraphDb(): SavedGraphDb {
  let connection: Promise<IDBDatabase> | undefined;

  const connect = (): Promise<IDBDatabase> =>
    (connection ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('graphs', { keyPath: 'id', autoIncrement: true });
        request.result.createObjectStore('chunks');
      };
      request.onsuccess = () => {
        const db = request.result;
        // Dropped by the browser (site data cleared), or in a newer version's way: the next call reconnects
        db.onclose = () => (connection = undefined);
        db.onversionchange = () => {
          db.close();
          connection = undefined;
        };
        resolve(db);
      };
      request.onerror = () => {
        connection = undefined;
        reject(request.error);
      };
    }));

  const read = async (ranges: readonly ChunkRange[]): Promise<Points[][]> => {
    const chunks = (await connect()).transaction('chunks').objectStore('chunks');
    return Promise.all(
      ranges.map(async (range) => {
        const packed = await result<Float64Array[]>(chunks.getAll(chunkRange(range)));
        if (packed.length <= range.to - range.from) throw new Error('This saved graph is no longer on this browser.');
        return packed.map(unpackChunk);
      })
    );
  };

  return {
    read,

    async list() {
      const graphs = await result<StoredGraph[]>((await connect()).transaction('graphs').objectStore('graphs').getAll());
      return graphs.reverse();
    },

    async add({ name, source, lines }) {
      const tx = (await connect()).transaction(['graphs', 'chunks'], 'readwrite', { durability: 'strict' });
      const saved = finished(tx);
      const [graphs, chunks] = [tx.objectStore('graphs'), tx.objectStore('chunks')];
      const record: Omit<StoredGraph, 'id'> = {
        name,
        source,
        savedAt: Date.now(),
        startMs: Math.min(...lines.map(({ points: { times } }) => times[0])),
        endMs: Math.max(...lines.map(({ points: { times } }) => times[times.length - 1])),
        points: lines.reduce((sum, { points: { times } }) => sum + times.length, 0),
        bytes: 0,
        lines: []
      };
      const write = async () => {
        const id = (await result(graphs.add(record))) as number;
        for (const [line, { topic, unit, index, points }] of lines.entries()) {
          const levels = buildLevels(points);
          const starts = levels.map(({ times }) => chunkStarts(times));
          record.lines.push({ topic, unit, index, levels: starts });
          record.bytes += levels.reduce((sum, { times }) => sum + times.length * BYTES_PER_POINT, 0);
          // Waits for each line's chunks, so a long Run is never copied into the queue all at once
          await Promise.all(
            levels.flatMap((level, l) =>
              Array.from(starts[l], (_, chunk) => result(chunks.put(packChunk(level, chunk), [id, line, l, chunk])))
            )
          );
        }
        await result(graphs.put({ ...record, id }));
        return { ...record, id };
      };
      // Handled below, once the write it follows has settled
      saved.catch(() => undefined);
      try {
        const graph = await write();
        await saved;
        return graph;
      } catch (error) {
        try {
          tx.abort();
        } catch {
          // The write that failed has aborted it already
        }
        throw error;
      }
    },

    async remove(id) {
      const tx = (await connect()).transaction(['graphs', 'chunks'], 'readwrite');
      const removed = finished(tx);
      tx.objectStore('graphs').delete(id);
      tx.objectStore('chunks').delete(IDBKeyRange.bound([id], [id + 1]));
      await removed;
    },

    async readLines({ id, lines }) {
      const saved = await read(
        lines.map(({ levels: [starts] }, line) => ({ graphId: id, line, level: 0, from: 0, to: starts.length - 1 }))
      );
      return lines.map(({ topic, unit, index }, line) => ({ topic, unit, index, points: joinChunks(saved[line]) }));
    }
  };
}

function joinChunks(chunks: readonly Points[]): Points {
  const join = (part: keyof Points) => {
    const joined = new Float64Array(chunks.reduce((sum, chunk) => sum + chunk[part].length, 0));
    let at = 0;
    for (const chunk of chunks) {
      joined.set(chunk[part], at);
      at += chunk[part].length;
    }
    return joined;
  };
  return { times: join('times'), values: join('values') };
}
