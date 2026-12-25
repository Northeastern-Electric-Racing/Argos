/**
 * Binary search for the insertion index to keep `arr` sorted by `x`.
 * Returns the index at which `x` should be inserted.
 */
export function binarySearchInsertIndex(arr: readonly { x: number }[], x: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    // shift right, same as mid = Math.floor((lo + hi) / 2) but avoids potential overflow
    // interesting article: https://research.google/blog/extra-extra-read-all-about-it-nearly-all-binary-searches-and-mergesorts-are-broken/
    const mid = (lo + hi) >>> 1;
    if (arr[mid].x < x) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/** The first index of sorted `times` whose time is at least `t` (or, with `after`, past it). */
export function timeIndex(times: Float64Array, t: number, after = false): number {
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] < t || (after && times[mid] === t)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
