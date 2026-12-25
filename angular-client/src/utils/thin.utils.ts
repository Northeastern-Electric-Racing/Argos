/**
 * Thins samples [start, end) to at most four a bucket (M4): calls `keep` with the index of each bucket's first, lowest,
 * highest and last sample, in time order. Only real samples are kept, at their own times, and every bucket's peaks are
 * among them, so with a bucket a pixel column wide or narrower the thinned line draws like the full one.
 */
export function thin(
  times: Float64Array,
  values: Float64Array,
  { start = 0, end = times.length, bucketOf }: { start?: number; end?: number; bucketOf: (time: number) => number },
  keep: (index: number) => void
): void {
  for (let i = start; i < end; ) {
    const bucket = bucketOf(times[i]);
    let lo = i;
    let hi = i;
    let j = i + 1;
    for (; j < end && bucketOf(times[j]) === bucket; j++) {
      // A NaN never compares, so one that opens the bucket gives way to the first real value
      if (values[j] < values[lo] || Number.isNaN(values[lo])) lo = j;
      if (values[j] > values[hi] || Number.isNaN(values[hi])) hi = j;
    }
    const inner = Math.min(lo, hi);
    const outer = Math.max(lo, hi);
    keep(i);
    if (inner > i) keep(inner);
    if (outer > inner) keep(outer);
    if (j - 1 > outer) keep(j - 1);
    i = j;
  }
}
