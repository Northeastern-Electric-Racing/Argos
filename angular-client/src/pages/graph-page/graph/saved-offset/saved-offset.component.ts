import { ChangeDetectionStrategy, Component, ElementRef, model, signal, viewChild } from '@angular/core';
import { UiButtonDirective } from 'src/ui/button/button.directive';
import { UiInputDirective } from 'src/ui/field/field.directive';
import { injectFocusAfterRender } from 'src/ui/focus/focus-after-render';
import { clampOffset, describeOffset, formatOffset, nudgeForKey, NUDGES_MS, parseOffset } from '../saved-offset.utils';

/**
 * Slides the saved graph along the time axis by exact amounts, to line it up with the live one: buttons for each amount
 * either way, arrow keys anywhere in the group, and a field to read the offset and type one. It only holds the offset;
 * the graph draws the saved graph that much later.
 */
@Component({
  selector: 'saved-offset',
  templateUrl: './saved-offset.component.html',
  imports: [UiButtonDirective, UiInputDirective],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export default class SavedOffsetComponent {
  /** How much later (ms; negative for earlier) the saved graph is drawn. */
  readonly offsetMs = model.required<number>();

  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('field');
  private readonly focusAfterRender = injectFocusAfterRender();
  /** True once Enter was pressed on text that isn't a number of seconds, until it changes. */
  protected readonly invalid = signal(false);

  protected readonly format = formatOffset;
  protected readonly describe = describeOffset;
  protected readonly earlier = NUDGES_MS.map((ms) => ({ ms: -ms, label: `−${ms / 1000} s` }));
  protected readonly later = [...NUDGES_MS].reverse().map((ms) => ({ ms, label: `+${ms / 1000} s` }));

  protected nudge(ms: number): void {
    this.offsetMs.update((offset) => clampOffset(offset + ms));
  }

  protected reset(): void {
    this.offsetMs.set(0);
    // The button just pressed is now disabled
    this.focusAfterRender(() => this.field().nativeElement);
  }

  protected onKeydown(event: KeyboardEvent): void {
    const inField = event.target === this.field().nativeElement;
    // Left and right move the caret in the field
    if (inField && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) return;
    const nudge = nudgeForKey(event);
    if (nudge === undefined) return;
    event.preventDefault();
    if (inField) this.takeTyped();
    this.nudge(nudge);
    if (inField) this.showSelected();
  }

  protected onEnter(): void {
    if (this.takeTyped()) this.showSelected();
    else this.invalid.set(true);
  }

  protected onBlur(): void {
    this.takeTyped();
    this.showOffset();
  }

  /** Sets the offset to what is typed; false, changing nothing, when that isn't a number of seconds. */
  private takeTyped(): boolean {
    const typed = parseOffset(this.field().nativeElement.value);
    if (typed !== undefined) this.offsetMs.set(typed);
    return typed !== undefined;
  }

  /** Puts the offset back in the field, over what was typed (which the template's binding wouldn't notice). */
  protected showOffset(): void {
    this.invalid.set(false);
    this.field().nativeElement.value = formatOffset(this.offsetMs());
  }

  /** Shows the offset selected, as on focus, so the next thing typed replaces it. */
  private showSelected(): void {
    this.showOffset();
    this.field().nativeElement.select();
  }
}
