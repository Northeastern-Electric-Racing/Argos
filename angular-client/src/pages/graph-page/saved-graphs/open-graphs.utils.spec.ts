import { StoredGraph } from './saved-graph-db';
import { colorSlot, graphColor, lineUpOffsets, sharedWindow } from './open-graphs.utils';

const graph = (startMs: number, endMs: number) => ({ startMs, endMs }) as StoredGraph;

describe('lineUpOffsets', () => {
  const runs = [graph(1_000_000, 1_600_000), graph(5_000_000, 5_300_000)];

  it("starts every graph with the first one, which keeps its own times, when that's all there is", () => {
    expect(lineUpOffsets(runs)).toEqual([0, -4_000_000]);
  });

  it('starts every graph with the data on screen', () => {
    expect(lineUpOffsets(runs, 9_000_000)).toEqual([8_000_000, 4_000_000]);
  });
});

describe('sharedWindow', () => {
  const runs = [graph(1_000_000, 1_600_000), graph(5_000_000, 5_300_000)];

  it('spans the longest graph once they are lined up', () => {
    expect(sharedWindow(runs, [0, -4_000_000])).toEqual({ min: 1_000_000, max: 1_600_000 });
  });

  it('takes in the data on screen too, however long', () => {
    expect(sharedWindow(runs, [0, -4_000_000], { min: 1_000_000, max: 2_000_000 })).toEqual({
      min: 1_000_000,
      max: 2_000_000
    });
  });

  it('leaves a graph of one point some axis', () => {
    expect(sharedWindow([graph(1_000, 1_000)], [0])).toEqual({ min: 1_000, max: 2_000 });
  });

  it('is left to the data when no graph is open', () => {
    expect(sharedWindow([], [], { min: 0, max: 1 })).toBeUndefined();
  });
});

describe('graph colors', () => {
  it('takes the first color no open graph has, so closing one never recolors the others', () => {
    expect(colorSlot([])).toBe(0);
    expect(colorSlot([0, 1, 3])).toBe(2);
  });

  it('is different for ten graphs', () => {
    expect(new Set(Array.from({ length: 10 }, (_, slot) => graphColor(slot))).size).toBe(10);
  });
});
