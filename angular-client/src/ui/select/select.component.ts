import { Combobox, ComboboxPopup, ComboboxWidget } from '@angular/aria/combobox';
import { Listbox, Option } from '@angular/aria/listbox';
import { CdkConnectedOverlay, OverlayModule } from '@angular/cdk/overlay';
import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  forwardRef,
  input,
  output,
  signal,
  viewChild
} from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import { UiIconComponent } from 'src/ui/icon/icon.component';
import { listboxClasses, listboxPopupClass } from '../recipes/listbox';
import { SelectSize, selectArrowClass, selectTriggerClass } from '../recipes/select';

/**
 * Single-select dropdown built from Angular Aria's Combobox + Listbox, positioned with a CDK
 * connected overlay, following the Aria "Select" pattern guide. Works with ngModel; `(selectionChange)`
 * emits each pick.
 */
@Component({
  selector: 'ui-select',
  templateUrl: './select.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // The 10rem default min width is zero-specificity (:where), so a consumer's min-w-* class always wins.
  host: { class: 'inline-block [:where(&)]:min-w-40' },
  imports: [Combobox, ComboboxPopup, ComboboxWidget, Listbox, Option, OverlayModule, UiIconComponent],
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => UiSelectComponent), multi: true }]
})
export class UiSelectComponent<T> implements ControlValueAccessor {
  options = input<T[]>([]);
  /** Property of each option to show as its label; options are shown as-is when unset. */
  optionLabel = input<string | undefined>(undefined);
  placeholder = input('Select…');
  ariaLabel = input<string | undefined>(undefined);
  inputId = input<string | undefined>(undefined);
  size = input<SelectSize>('md');

  selectionChange = output<T>();

  protected readonly lb = listboxClasses;
  protected readonly arrowClass = selectArrowClass;
  protected triggerClass = computed(() => selectTriggerClass(this.size()));
  protected popupClass = computed(() => listboxPopupClass('grow', this.size()));

  private listbox = viewChild(Listbox);
  private combobox = viewChild(Combobox);
  private overlay = viewChild(CdkConnectedOverlay);
  /**
   * The popup is at least as wide as the trigger and grows for a long option. The overlay pane takes the
   * popup's real width (not matchWidth), so the CDK can flip it to end-aligned when it would leave the
   * viewport (the camera's select sits at the right edge). Measured when the popup opens.
   */
  protected popupMinWidth = computed(() =>
    this.expanded() ? this.combobox()?.element.getBoundingClientRect().width ?? 0 : 0
  );
  protected expanded = signal(false);
  protected disabled = signal(false);
  private selected = signal<T | undefined>(undefined);

  protected current = this.selected.asReadonly();
  protected selectedValues = computed(() => {
    const current = this.current();
    return current === undefined || current === null ? [] : [current];
  });
  protected display = computed(() => {
    const current = this.current();
    return current === undefined || current === null ? undefined : this.labelOf(current);
  });

  private onChange: (value: T) => void = () => {};
  private onTouched: () => void = () => {};

  constructor() {
    afterRenderEffect(() => {
      this.listbox()?.scrollActiveItemIntoView();
      // The options render after the pane is first placed; place it again now that it has its width.
      if (this.expanded()) this.overlay()?.overlayRef?.updatePosition();
    });
  }

  labelOf(option: T): string {
    const key = this.optionLabel();
    if (key && option && typeof option === 'object') {
      return String((option as Record<string, unknown>)[key] ?? '');
    }
    return String(option ?? '');
  }

  protected onValuesChange(values: T[]): void {
    const [next] = values;
    if (next === undefined || next === this.current()) return;
    this.selected.set(next);
    this.onChange(next);
    this.selectionChange.emit(next);
  }

  protected commit(): void {
    this.expanded.set(false);
    this.onTouched();
  }

  writeValue(value: T | null): void {
    this.selected.set(value ?? undefined);
  }

  registerOnChange(fn: (value: T) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(disabled: boolean): void {
    this.disabled.set(disabled);
  }
}
