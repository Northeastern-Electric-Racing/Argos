import { thin } from './thin.utils';

const kept = (times: number[], values: number[], bucketMs: number) => {
  const indexes: number[] = [];
  thin(Float64Array.from(times), Float64Array.from(values), { bucketOf: (time) => Math.floor(time / bucketMs) }, (i) =>
    indexes.push(i)
  );
  return indexes;
};

describe('thin', () => {
  it("keeps each bucket's first, lowest, highest and last sample, in time order", () => {
    expect(kept([0, 1, 2, 3, 4, 5, 10, 11], [5, 9, 6, 1, 7, 4, 2, 3], 10)).toEqual([0, 1, 3, 5, 6, 7]);
  });

  it('keeps a sample once when it is both an end and a peak', () => {
    expect(kept([0, 1, 2], [1, 2, 3], 10)).toEqual([0, 2]);
    expect(kept([0, 1, 2], [3, 3, 3], 10)).toEqual([0, 2]);
    expect(kept([0], [3], 10)).toEqual([0]);
  });

  it('keeps the peaks of a bucket that starts with a value that is not a number', () => {
    expect(kept([0, 1, 2, 3, 4], [NaN, 5, 9, -2, 4], 10)).toEqual([0, 2, 3, 4]);
  });

  it('leaves out nothing when every sample has its own bucket', () => {
    expect(kept([0, 10, 20, 30], [4, 3, 2, 1], 10)).toEqual([0, 1, 2, 3]);
  });
});
