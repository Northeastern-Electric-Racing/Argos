import { clampOffset, describeOffset, formatOffset, MAX_OFFSET_MS, nudgeForKey, parseOffset } from './saved-offset.utils';

const press = (key: string, modifiers: Partial<KeyboardEventInit> = {}) =>
  new KeyboardEvent('keydown', { key, ...modifiers });

describe('clampOffset', () => {
  it('keeps whole milliseconds, so repeated nudges add up exactly', () => {
    let offset = 0;
    for (let i = 0; i < 1_000; i++) offset = clampOffset(offset + 10);

    expect(offset).toBe(10_000);
    expect(clampOffset(12.4)).toBe(12);
  });

  it('stops at a day either way', () => {
    expect(clampOffset(MAX_OFFSET_MS + 1)).toBe(MAX_OFFSET_MS);
    expect(clampOffset(-Infinity)).toBe(-MAX_OFFSET_MS);
  });

  it('is never -0, which would read as "-0"', () => {
    expect(Object.is(clampOffset(-0.2), 0)).toBe(true);
  });
});

describe('formatOffset', () => {
  it('signs the seconds, to the hundredth', () => {
    expect(formatOffset(12_340)).toBe('+12.34 s');
    expect(formatOffset(-3_000)).toBe('−3.00 s');
    expect(formatOffset(0)).toBe('0.00 s');
  });

  it('shows milliseconds only when there are any', () => {
    expect(formatOffset(1_005)).toBe('+1.005 s');
    expect(formatOffset(-1)).toBe('−0.001 s');
  });
});

describe('parseOffset', () => {
  it('reads typed seconds as whole milliseconds, with or without a sign', () => {
    expect(parseOffset('12.34')).toBe(12_340);
    expect(parseOffset(' +12.34 ')).toBe(12_340);
    expect(parseOffset('-3')).toBe(-3_000);
    expect(parseOffset('.5')).toBe(500);
    expect(parseOffset('1.0004')).toBe(1_000);
  });

  it('reads back what formatOffset writes, unit and all', () => {
    for (const ms of [0, 12_340, -3_000, 1_005]) expect(parseOffset(formatOffset(ms))).toBe(ms);
    expect(parseOffset('8.37s')).toBe(8_370);
  });

  it('holds what it reads to a day', () => {
    expect(parseOffset('999999999')).toBe(MAX_OFFSET_MS);
  });

  it('is undefined for anything else', () => {
    for (const text of ['', '+', '.', 'abc', '1.2.3', '--1', '1e3', 'NaN']) expect(parseOffset(text)).toBeUndefined();
  });
});

describe('describeOffset', () => {
  it('says which way the saved graph sits, in words', () => {
    expect(describeOffset(12_340)).toBe('12.34 s later');
    expect(describeOffset(-500)).toBe('0.50 s earlier');
    expect(describeOffset(0)).toBe('0 s');
  });
});

describe('nudgeForKey', () => {
  it('nudges a tenth of a second with left and right, a hundredth with up and down', () => {
    expect(nudgeForKey(press('ArrowRight'))).toBe(100);
    expect(nudgeForKey(press('ArrowLeft'))).toBe(-100);
    expect(nudgeForKey(press('ArrowUp'))).toBe(10);
    expect(nudgeForKey(press('ArrowDown'))).toBe(-10);
  });

  it('nudges ten times as far with shift', () => {
    expect(nudgeForKey(press('ArrowRight', { shiftKey: true }))).toBe(1_000);
    expect(nudgeForKey(press('ArrowDown', { shiftKey: true }))).toBe(-100);
  });

  it("leaves the browser's and the system's own arrow shortcuts alone, and every other key", () => {
    for (const modifier of ['altKey', 'ctrlKey', 'metaKey']) {
      expect(nudgeForKey(press('ArrowLeft', { [modifier]: true }))).toBeUndefined();
    }
    for (const key of ['Tab', 'Enter', ' ', '5', 'PageUp']) expect(nudgeForKey(press(key))).toBeUndefined();
  });
});
