import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** One way to save a graph, in the Save dialog: its name and what it does, its buttons beside them, the rest below. */
@Component({
  selector: 'save-option',
  templateUrl: './save-option.component.html',
  host: { class: 'block border-t border-solid border-border pt-3' },
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class SaveOptionComponent {
  name = input.required<string>();
  hint = input.required<string>();
}
