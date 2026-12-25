import { Points } from './graph-levels.utils';
import { createChunkReader } from './chunk-reader';
import { ChunkRange } from './saved-graph-db';

/** 160 bytes a chunk, so budgets are easy to count in. */
const CHUNK: Points = { times: new Float64Array(10), values: new Float64Array(10) };
const CHUNK_BYTES = 160;

const settle = () => new Promise((resolve) => setTimeout(resolve));

function setup(budgetChunks = 100) {
  const reads: { ranges: readonly ChunkRange[]; resolve: () => void; reject: (error: Error) => void }[] = [];
  const onRead = vi.fn();
  const onError = vi.fn();
  const reader = createChunkReader({
    read: (ranges) =>
      new Promise((resolve, reject) => {
        const chunks = ranges.map(({ from, to }) => Array.from({ length: to - from + 1 }, () => ({ ...CHUNK })));
        reads.push({ ranges, resolve: () => resolve(chunks), reject });
      }),
    budgetBytes: budgetChunks * CHUNK_BYTES,
    onRead,
    onError
  });
  /** One redraw: asks for these chunks of graph 1's first line at level 0, and says which were in memory. */
  const draw = async (...chunks: number[]) => {
    const held = chunks.map((chunk) => reader.chunk({ graphId: 1, line: 0, level: 0, chunk }) !== undefined);
    await settle();
    return held;
  };
  const land = async () => {
    reads.at(-1)!.resolve();
    await settle();
  };
  return { reader, reads, onRead, onError, draw, land };
}

describe('chunk reader', () => {
  it('reads what a redraw is missing in one go, neighbours together, then asks for a redraw', async () => {
    const { reader, reads, onRead, draw, land } = setup();
    reader.chunk({ graphId: 1, line: 3, level: 1, chunk: 7 });

    expect(await draw(4, 5, 6, 9)).toEqual([false, false, false, false]);

    expect(reads.length).toBe(1);
    expect(reads[0].ranges).toEqual([
      { graphId: 1, line: 3, level: 1, from: 7, to: 7 },
      { graphId: 1, line: 0, level: 0, from: 4, to: 6 },
      { graphId: 1, line: 0, level: 0, from: 9, to: 9 }
    ]);
    expect(onRead).not.toHaveBeenCalled();

    await land();

    expect(onRead).toHaveBeenCalledTimes(1);
    expect(await draw(4, 5, 6, 9)).toEqual([true, true, true, true]);
    expect(reads.length).toBe(1);
  });

  it('starts no second read while one is under way, so a fast zoom never queues reads for views gone by', async () => {
    const { reads, onRead, draw, land } = setup();
    await draw(0);
    await draw(1);
    await draw(2);
    expect(reads.length).toBe(1);

    await land();
    // Chunk 2 is still missing: the redraw asks for it, and never for 1
    expect(onRead).toHaveBeenCalledTimes(1);
    await draw(2);

    expect(reads.length).toBe(2);
    expect(reads[1].ranges).toEqual([{ graphId: 1, line: 0, level: 0, from: 2, to: 2 }]);
  });

  it('asks for no redraw when the view on screen by then was already whole', async () => {
    const { onRead, draw, land } = setup();
    await draw(0);
    await land();
    onRead.mockClear();

    await draw(5);
    await draw(0);
    await land();

    expect(onRead).not.toHaveBeenCalled();
  });

  it('lets go of what was drawn longest ago once over its budget', async () => {
    const { reader, draw, land } = setup(3);
    for (const chunk of [0, 1, 2]) {
      await draw(chunk);
      await land();
    }
    await draw(0);
    await draw(3);
    await land();

    expect(reader.bytes()).toBe(3 * CHUNK_BYTES);
    expect(await draw(0, 2, 3)).toEqual([true, true, true]);
    expect(await draw(1)).toEqual([false]);
  });

  it('keeps everything on screen, however far over budget that is', async () => {
    const { reader, draw, land } = setup(2);

    await draw(0, 1, 2, 3, 4);
    await land();

    expect(await draw(0, 1, 2, 3, 4)).toEqual([true, true, true, true, true]);
    expect(reader.bytes()).toBe(5 * CHUNK_BYTES);
  });

  it('forgets a closed graph, even one whose points were still being read', async () => {
    const { reader, draw, land } = setup();
    await draw(0);
    await land();
    await draw(1);

    reader.forget(1);
    await land();

    expect(reader.bytes()).toBe(0);
  });

  it('passes on a failed read, and tries again only when the view next changes', async () => {
    const { reads, onRead, onError, draw } = setup();
    await draw(0);
    const gone = new Error('gone');

    reads[0].reject(gone);
    await settle();

    expect(onError).toHaveBeenCalledWith(gone);
    expect(onRead).not.toHaveBeenCalled();
    expect(reads.length).toBe(1);
    await draw(0);
    expect(reads.length).toBe(2);
  });
});
