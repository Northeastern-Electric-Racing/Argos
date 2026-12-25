import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { UiButtonDirective } from 'src/ui/button/button.directive';
import { UiIconComponent } from 'src/ui/icon/icon.component';
import { SavedGraph } from '../saved-chart.utils';
import { BADGE_PATHS, letterOffset, savedLook } from '../saved-look.utils';

/**
 * The saved graphs' legend: a button each, showing its line style and lettered badge, that hides and shows it. While
 * the mouse is over an entry, or keyboard focus is on it, its lines come forward (`spotlight`). Drawn in grey, since
 * color says which topic a line is; the live chart's own legend lists those.
 */
@Component({
  selector: 'saved-legend',
  templateUrl: './saved-legend.component.html',
  host: { class: 'block' },
  imports: [UiButtonDirective, UiIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class SavedLegendComponent {
  graphs = input.required<readonly SavedGraph[]>();
  /** The ids of the saved graphs that are hidden. */
  hidden = input.required<ReadonlySet<string>>();
  /** Asks to hide a saved graph, or to show it again. */
  toggled = output<string>();
  /** The saved graph to bring forward, or undefined for none. */
  spotlight = output<string | undefined>();

  protected readonly entries = computed(() =>
    this.graphs().map(({ id, name }, slot) => {
      const look = savedLook(slot);
      return {
        id,
        name,
        shown: !this.hidden().has(id),
        letter: look.letter,
        letterY: letterOffset(look.badge),
        badge: BADGE_PATHS[look.badge],
        dash: look.dash.join(' ')
      };
    })
  );

  /** Mouse only: a tap would leave the others faded until the next one. */
  protected onPointerEnter({ pointerType }: PointerEvent, id: string): void {
    if (pointerType === 'mouse') this.spotlight.emit(id);
  }

  /** Keyboard focus only: a click focuses the button too, and would leave the others faded after the mouse has gone. */
  protected onFocus({ target }: FocusEvent, id: string): void {
    if ((target as HTMLElement).matches(':focus-visible')) this.spotlight.emit(id);
  }
}
