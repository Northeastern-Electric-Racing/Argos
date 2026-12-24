import { ComponentFixture, TestBed } from '@angular/core/testing';
import SavedOffsetComponent from './saved-offset.component';

describe('SavedOffsetComponent', () => {
  let fixture: ComponentFixture<SavedOffsetComponent>;

  beforeEach(() => {
    fixture = TestBed.createComponent(SavedOffsetComponent);
    document.body.appendChild(fixture.nativeElement as HTMLElement);
    offsetTo(0);
  });

  afterEach(() => fixture.destroy());

  function offsetTo(ms: number): void {
    fixture.componentRef.setInput('offsetMs', ms);
    fixture.detectChanges();
  }

  const offset = () => fixture.componentInstance.offsetMs();
  const element = () => fixture.nativeElement as HTMLElement;
  const field = () => element().querySelector('input')!;
  const button = (name: string) =>
    Array.from(element().querySelectorAll('button')).find((b) => b.textContent!.trim() === name)!;

  function click(name: string): void {
    button(name).click();
    fixture.detectChanges();
  }

  function press(target: HTMLElement, key: string, modifiers: KeyboardEventInit = {}): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers });
    target.focus();
    target.dispatchEvent(event);
    fixture.detectChanges();
    return event;
  }

  function type(text: string): void {
    field().focus();
    field().value = text;
    field().dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
  }

  function blur(): void {
    field().blur();
    fixture.detectChanges();
  }

  it('nudges by exactly what each button says, either way', () => {
    const names = Array.from(element().querySelectorAll('button'), (b) => b.textContent!.trim());
    expect(names).toEqual([
      ...['−10 s', '−1 s', '−0.1 s', '−0.01 s'],
      ...['+0.01 s', '+0.1 s', '+1 s', '+10 s'],
      'Reset Offset'
    ]);

    click('+10 s');
    click('+1 s');
    click('+1 s');
    click('+0.1 s');
    click('+0.01 s');
    expect(offset()).toBe(12_110);
    for (const name of ['−10 s', '−1 s', '−0.1 s', '−0.01 s']) click(name);
    expect(offset()).toBe(1_000);
  });

  it('says which way each button goes, in names that start with what they show', () => {
    expect(button('+1 s').getAttribute('aria-label')).toBe('+1 s later');
    expect(button('−0.1 s').getAttribute('aria-label')).toBe('−0.1 s earlier');
    expect(element().querySelector('[role="group"]')!.getAttribute('aria-label')).toBe('Saved graph offset');
  });

  it('shows the offset in the field, and tells screen readers', () => {
    offsetTo(-3_200);

    expect(field().value).toBe('−3.20 s');
    expect(field().getAttribute('role')).toBe('spinbutton');
    expect(field().getAttribute('aria-valuenow')).toBe('-3.2');
    expect(field().getAttribute('aria-valuetext')).toBe('3.20 s earlier');
    expect(element().querySelector('[role="status"]')!.textContent).toContain('3.20 s earlier');
  });

  describe('typing an offset', () => {
    it('takes it on Enter, not while it is half typed', () => {
      type('12');
      expect(offset()).toBe(0);
      type('12.34');
      press(field(), 'Enter');

      expect(offset()).toBe(12_340);
      expect(field().value).toBe('+12.34 s');
    });

    it('selects the offset after each entry or nudge, so typing again replaces it', () => {
      const selected = () => field().value.slice(field().selectionStart!, field().selectionEnd!);
      type('5');
      press(field(), 'Enter');
      expect(selected()).toBe('+5.00 s');

      press(field(), 'ArrowUp');
      expect(selected()).toBe('+5.01 s');
    });

    it('takes it when the field loses focus', () => {
      type('-3');
      blur();

      expect(offset()).toBe(-3_000);
      expect(field().value).toBe('−3.00 s');
    });

    it('marks what it cannot read, leaves the graph alone, and goes back to the offset on blur', () => {
      offsetTo(500);
      type('soon');
      press(field(), 'Enter');

      expect(offset()).toBe(500);
      expect(field().getAttribute('aria-invalid')).toBe('true');
      expect(field().value).toBe('soon');

      blur();
      expect(field().value).toBe('+0.50 s');
      expect(field().getAttribute('aria-invalid')).toBeNull();
    });

    it('clears the mark once typing goes on', () => {
      type('soon');
      press(field(), 'Enter');
      type('1');

      expect(field().getAttribute('aria-invalid')).toBeNull();
    });

    it('drops the typed text on Escape', () => {
      offsetTo(500);
      type('9');
      press(field(), 'Escape');
      blur();

      expect(offset()).toBe(500);
      expect(field().value).toBe('+0.50 s');
    });
  });

  describe('arrow keys', () => {
    it('nudge from any of the buttons, keeping the page from scrolling', () => {
      const event = press(button('+10 s'), 'ArrowRight');
      expect(offset()).toBe(100);
      expect(event.defaultPrevented).toBe(true);

      press(button('+10 s'), 'ArrowLeft', { shiftKey: true });
      expect(offset()).toBe(-900);
      press(button('−1 s'), 'ArrowUp');
      expect(offset()).toBe(-890);
    });

    it('nudge once for each repeat of a held key', () => {
      for (let i = 0; i < 30; i++) press(button('+1 s'), 'ArrowRight', { repeat: i > 0 });

      expect(offset()).toBe(3_000);
    });

    it('move the caret left and right in the field, and nudge up and down from what is typed', () => {
      type('12.3');
      expect(press(field(), 'ArrowLeft').defaultPrevented).toBe(false);
      expect(offset()).toBe(0);

      press(field(), 'ArrowUp');
      expect(offset()).toBe(12_310);
      expect(field().value).toBe('+12.31 s');
    });

    it('leave other keys to the browser', () => {
      expect(press(button('+1 s'), 'Tab').defaultPrevented).toBe(false);
      expect(press(button('+1 s'), 'ArrowLeft', { altKey: true }).defaultPrevented).toBe(false);
      expect(offset()).toBe(0);
    });
  });

  it('puts the saved graph back with Reset Offset, which moves focus on rather than dropping it', async () => {
    expect(button('Reset Offset').disabled).toBe(true);
    offsetTo(12_340);
    expect(button('Reset Offset').disabled).toBe(false);

    button('Reset Offset').focus();
    click('Reset Offset');
    await fixture.whenStable();

    expect(offset()).toBe(0);
    expect(field().value).toBe('0.00 s');
    expect(document.activeElement).toBe(field());
  });
});
