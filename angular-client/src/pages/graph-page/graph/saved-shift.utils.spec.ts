import { describeShift, formatShift, MAX_SHIFT_MS, spanInView, toShift } from './saved-shift.utils';

describe('toShift', () => {
  it('keeps whole milliseconds, so a shift is what the page says it is', () => {
    expect(toShift(6_249.6)).toBe(6_250);
    expect(Object.is(toShift(-0.2), 0)).toBe(true);
  });

  it('stops an hour either way', () => {
    expect(toShift(MAX_SHIFT_MS + 1)).toBe(MAX_SHIFT_MS);
    expect(toShift(-MAX_SHIFT_MS - 1)).toBe(-MAX_SHIFT_MS);
  });
});

describe('formatShift', () => {
  it('signs the shift, later as plus, to a hundredth of a second', () => {
    expect(formatShift(6_250)).toBe('+6.25 s');
    expect(formatShift(-6_254)).toBe('−6.25 s');
    expect(formatShift(0)).toBe('0.00 s');
  });

  it('gives no sign to a shift that rounds to nothing', () => {
    expect(formatShift(-4)).toBe('0.00 s');
  });

  it('counts minutes from a minute up, carrying a rounded-up 60 s', () => {
    expect(formatShift(66_250)).toBe('+1:06.25');
    expect(formatShift(-600_000)).toBe('−10:00.00');
    expect(formatShift(59_999)).toBe('+1:00.00');
  });
});

describe('describeShift', () => {
  it('says which way the saved graph moved', () => {
    expect(describeShift(6_250)).toBe('6.25 seconds later');
    expect(describeShift(-66_250)).toBe('1 minute 6.25 seconds earlier');
    expect(describeShift(-120_000)).toBe('2 minutes 0.00 seconds earlier');
    expect(describeShift(0)).toBe('Not shifted');
  });
});

describe('spanInView', () => {
  const view = { min: 0, max: 100, left: 40, right: 240 }; // 2 px per ms

  it('is the pixels of the plot the span covers, with the ends that are in view', () => {
    expect(spanInView({ min: 10, max: 60 }, view)).toEqual({ left: 20, width: 100, start: true, end: true });
  });

  it('is cut off at the plot edges', () => {
    expect(spanInView({ min: -50, max: 60 }, view)).toEqual({ left: 0, width: 120, start: false, end: true });
    expect(spanInView({ min: 50, max: 200 }, view)).toEqual({ left: 100, width: 100, start: true, end: false });
  });

  it('is nothing for a span out of view', () => {
    expect(spanInView({ min: 100, max: 200 }, view)).toBeUndefined();
    expect(spanInView({ min: -20, max: -10 }, view)).toBeUndefined();
  });
});
