import { Points } from './graph-levels.utils';
import { ChunkRange, SavedGraphDb } from './saved-graph-db';

export type ChunkRef = Omit<ChunkRange, 'from' | 'to'> & { chunk: number };

export type ChunkReader = ReturnType<typeof createChunkReader>;

const keyOf = ({ graphId, line, level, chunk }: ChunkRef) => `${graphId}/${line}/${level}/${chunk}`;
const bytesOf = ({ times, values }: Points) => times.byteLength + values.byteLength;

/** Neighbouring chunks as ranges, each read with one request. */
function toRanges(refs: Iterable<ChunkRef>): ChunkRange[] {
  const ranges: ChunkRange[] = [];
  for (const { chunk, ...at } of refs) {
    const last = ranges.at(-1);
    const follows =
      last?.graphId === at.graphId && last.line === at.line && last.level === at.level && last.to === chunk - 1;
    if (follows) last.to = chunk;
    else ranges.push({ ...at, from: chunk, to: chunk });
  }
  return ranges;
}

/**
 * The chunks held in memory for every open graph. A redraw asks for the ones its view needs: those in memory come back
 * at once, and the rest are read together after it, one read at a time, with `onRead` then asking for another redraw.
 * Over `budgetBytes`, the chunks drawn longest ago go first; the view on screen is always kept whole.
 */
export function createChunkReader({
  read,
  budgetBytes,
  onRead,
  onError
}: {
  read: SavedGraphDb['read'];
  budgetBytes: number;
  onRead: () => void;
  onError: (error: unknown) => void;
}) {
  /** Least recently drawn first (a Map keeps insertion order). */
  const held = new Map<string, { points: Points; redraw: number }>();
  let heldBytes = 0;
  /** Counts redraws, to tell the chunks on screen from the ones drawn before. */
  let redraw = 0;
  /** What the latest redraw asked for and wasn't in memory. */
  let missing = new Map<string, ChunkRef>();
  let inRedraw = false;
  let reading = false;
  /** The graphs closed since the read under way began, whose points it must not bring back. */
  const forgotten = new Set<number>();

  function hold(ref: ChunkRef, points: Points): void {
    const key = keyOf(ref);
    // One read for a view gone by is not on screen
    held.set(key, { points, redraw: missing.has(key) ? redraw : 0 });
    heldBytes += bytesOf(points);
  }

  function drop(key: string): void {
    heldBytes -= bytesOf(held.get(key)!.points);
    held.delete(key);
  }

  function trim(): void {
    for (const [key, chunk] of held) {
      if (heldBytes <= budgetBytes) return;
      if (chunk.redraw !== redraw) drop(key);
    }
  }

  async function readMissing(): Promise<void> {
    reading = true;
    forgotten.clear();
    const ranges = toRanges(missing.values());
    try {
      const chunks = await read(ranges);
      ranges.forEach(({ graphId, line, level, from }, i) => {
        if (forgotten.has(graphId)) return;
        chunks[i].forEach((points, j) => hold({ graphId, line, level, chunk: from + j }, points));
      });
      trim();
    } catch (error) {
      missing.clear();
      onError(error);
    } finally {
      reading = false;
    }
    if (missing.size) onRead();
  }

  function startRedraw(): void {
    if (inRedraw) return;
    inRedraw = true;
    redraw++;
    missing = new Map();
    // A redraw runs in one task, so this comes after its last line has asked
    queueMicrotask(() => {
      inRedraw = false;
      if (missing.size && !reading) void readMissing();
    });
  }

  return {
    /** A chunk, if it is in memory; if not, it is read after this redraw. */
    chunk(ref: ChunkRef): Points | undefined {
      startRedraw();
      const key = keyOf(ref);
      const hit = held.get(key);
      if (!hit) {
        missing.set(key, ref);
        return undefined;
      }
      held.delete(key);
      held.set(key, { points: hit.points, redraw });
      return hit.points;
    },
    /** Lets go of a closed graph's chunks. */
    forget(graphId: number): void {
      forgotten.add(graphId);
      for (const key of [...held.keys()]) if (key.startsWith(`${graphId}/`)) drop(key);
    },
    /** How much memory the held chunks take. */
    bytes: () => heldBytes
  };
}
