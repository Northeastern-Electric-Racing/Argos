import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SavedSeries } from '../saved-chart.utils';
import { createTrigger, Trigger } from '../trigger.utils';
import { describeShift, formatDuration, TriggerBarComponent } from './trigger-bar.component';

describe('formatDuration', () => {
  it('reads to a hundredth of a second, in minutes when there are any', () => {
    expect(formatDuration(7_418)).toBe('7.42 s');
    expect(formatDuration(-543)).toBe('0.54 s');
    expect(formatDuration(723_500)).toBe('12 min 3.50 s');
    expect(formatDuration(59_999)).toBe('1 min 0.00 s');
  });
});

describe('describeShift', () => {
  it('says which way the saved graph moved', () => {
    expect(describeShift(7_418)).toBe('Saved graph moved 7.42 s later');
    expect(describeShift(-543)).toBe('Saved graph moved 0.54 s earlier');
    expect(describeShift(0)).toBe("Saved graph hasn't moved");
  });
});

describe('TriggerBarComponent', () => {
  let fixture: ComponentFixture<TriggerBarComponent>;
  let trigger: Trigger;
  const plottable = signal<(key: string) => boolean>(() => true);

  /** 100 Hz, 0 to 100 at each of `launches` for a second. */
  const pedal = (launches: number[], start = 0): [number, number][] =>
    Array.from({ length: 2_000 }, (_, i) => [
      start + i * 10,
      launches.some((at) => i * 10 > at && i * 10 <= at + 1_000) ? 100 : 0
    ]);
  const saved = (key: string, points: [number, number][]): SavedSeries => ({
    key,
    times: Float64Array.from(points, ([t]) => t),
    values: Float64Array.from(points, ([, v]) => v)
  });

  async function render(launches = [6_000]): Promise<void> {
    trigger = createTrigger({
      savedGraph: signal([saved('Pedal 0', pedal(launches)), saved('Speed 0', pedal([8_000]))]),
      plottable,
      realTime: signal(true),
      savedStart: signal(0),
      placementMs: signal(0)
    });
    fixture = TestBed.createComponent(TriggerBarComponent);
    document.body.appendChild(fixture.nativeElement as HTMLElement);
    fixture.componentRef.setInput('trigger', trigger);
    await fixture.whenStable();
  }

  const host = () => fixture.nativeElement as HTMLElement;
  const status = () => host().querySelector('[role="status"]')!.textContent!.trim();
  const button = (name: string) =>
    Array.from(host().querySelectorAll('button')).find(
      (element) => (element.getAttribute('aria-label') ?? element.textContent!.trim()) === name
    );
  const level = () => host().querySelector<HTMLInputElement>('input[aria-label="Trigger level"]');
  const setLevel = async (value: string) => {
    level()!.value = value;
    level()!.dispatchEvent(new Event('input'));
    await fixture.whenStable();
  };
  const press = async (name: string) => {
    button(name)!.focus();
    button(name)!.click();
    await fixture.whenStable();
  };
  const feed = async (points: [number, number][]) => {
    points.forEach(([t, v]) => trigger.push('Pedal 0', t, v));
    await fixture.whenStable();
  };

  beforeEach(() => plottable.set(() => true));
  afterEach(() => fixture.destroy());

  it('reads as a sentence, filled in with the first signal, rising past its middle', async () => {
    await render();

    expect(level()!.value).toBe('50');
    expect(Array.from(host().querySelectorAll('[role="combobox"]'), (box) => box.textContent!.trim())).toEqual([
      expect.stringContaining('Pedal'),
      expect.stringContaining('rises past')
    ]);
    expect(button('Arm trigger')!.disabled).toBe(false);
    expect(status()).toBe('');
  });

  it('says why it cannot be armed when the saved graph never crosses the level, or there is none', async () => {
    await render();

    await setLevel('500');
    expect(status()).toBe('The saved graph never rises past 500. It goes from 0 to 100.');
    expect(button('Arm trigger')!.disabled).toBe(true);

    await setLevel('');
    expect(status()).toBe('Enter a level.');
    expect(button('Arm trigger')!.disabled).toBe(true);
  });

  it('says so when no saved line is plotted live', async () => {
    plottable.set(() => false);
    await render();

    expect(status()).toBe('None of the saved lines is plotted live, so there is nothing to trigger on.');
    expect(button('Arm trigger')!.disabled).toBe(true);
  });

  it('arms with Enter in the level', async () => {
    await render();
    level()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await fixture.whenStable();

    expect(trigger.waiting()).toBe(true);
    expect(document.activeElement).toBe(button('Cancel'));
  });

  it('steps through the saved crossings, only when there are several', async () => {
    await render([6_000]);
    expect(button('Next saved crossing')).toBeUndefined();
    fixture.destroy();

    await render([6_000, 12_000]);
    expect(host().textContent).toContain('1 of 2, 6.01 s in');
    expect(button('Previous saved crossing')!.getAttribute('aria-disabled')).toBe('true');
    await press('Next saved crossing');
    expect(host().textContent).toContain('2 of 2, 12.01 s in');
    expect(button('Next saved crossing')!.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(button('Next saved crossing'));
    await press('Next saved crossing');
    expect(trigger.chosen()).toBe(1);
  });

  it('says what it waits for and the live value, then how far the saved graph moved, and puts it back', async () => {
    await render();
    await press('Arm trigger');
    expect(status()).toBe('Waiting for Pedal to rise past 50');

    const live = pedal([13_000]);
    await feed(live.slice(0, 500));
    expect(host().textContent).toContain('now 0.0');

    await feed(live.slice(500));
    expect(status()).toBe('Lined up where Pedal rose past 50. Saved graph moved 7.00 s later.');

    await press('Put back');
    expect(trigger.shiftMs()).toBe(0);
    expect(button('Arm trigger')).toBeDefined();
  });

  it('says when the live signal is already past the level', async () => {
    await render();
    await press('Arm trigger');
    await feed([
      [0, 90],
      [10, 90]
    ]);

    expect(host().textContent).toContain('now 90.0, already past: it has to go back first');
  });

  it('warns when the data has a gap at the crossing', async () => {
    await render();
    await press('Arm trigger');
    await feed([
      [0, 0],
      [10, 0],
      [1_010, 100],
      [2_000, 100]
    ]);

    expect(status()).toContain('The data has a 1.00 s gap there, so it may be that far off.');
  });

  it('keeps keyboard focus on its button through every stage', async () => {
    await render();
    await press('Arm trigger');
    expect(document.activeElement).toBe(button('Cancel'));
    await feed(pedal([1_000]));
    expect(document.activeElement).toBe(button('Put back'));
    await press('Next live crossing');
    expect(document.activeElement).toBe(button('Cancel'));
    await press('Cancel');
    await press('Put back');
    expect(document.activeElement).toBe(button('Arm trigger'));
  });
});
