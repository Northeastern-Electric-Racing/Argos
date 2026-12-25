import { GraphStore } from './graph-store';

/** A GraphStore in memory, for specs: jsdom has no IndexedDB. */
export function memoryGraphStore(): GraphStore {
  const rows = new Map<number, { id: number; name: string; savedAt: number; file: Blob }>();
  let nextId = 1;
  return {
    list: async () =>
      Array.from(rows.values(), ({ id, name, savedAt, file }) => ({ id, name, savedAt, bytes: file.size })).reverse(),
    add: async ({ name, savedAt, file }) => {
      const id = nextId++;
      rows.set(id, { id, name, savedAt, file });
      return { id, name, savedAt, bytes: file.size };
    },
    file: async (id) => rows.get(id)?.file,
    delete: async (id) => void rows.delete(id)
  };
}
