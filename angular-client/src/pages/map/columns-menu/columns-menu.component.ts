import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  untracked,
  viewChild
} from '@angular/core';
import { UiIconButtonDirective } from 'src/ui/button/button.directive';
import { injectFocusAfterRender } from 'src/ui/focus/focus-after-render';
import { UiIconComponent } from 'src/ui/icon/icon.component';
import { UiPopoverComponent } from 'src/ui/popover/popover.component';
import { menuItemClass, menuSeparatorClass } from 'src/ui/recipes/menu';
import { checkboxClass } from 'src/ui/recipes/table';
import { COLUMNS, DEFAULT_COLUMNS, OPTIONAL_COLUMNS, OptionalColumn } from '../laps-columns';
import { MapPageService } from '../map-page.service';

/**
 * The Topics menu, in the sidebar's header left of View options: a checkbox for each of the laps table's columns after
 * # and Time, which shows or hides it at once, then Reset to default. Its button says Topics, the name engineers know
 * such values by; the code says columns, as a topic in Argos is a Zenoh key. It shows only while there's a table of laps
 * to change: on the Laps tab, with Laps open, once a lap has completed.
 *
 * It's a popover of checkboxes, not an Angular Aria menu as View options is: that closes as an item is chosen or it
 * loses the focus, and this stays open, to tick several in a row, until Escape or a click outside.
 */
@Component({
  selector: 'map-columns-menu',
  templateUrl: './columns-menu.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [UiIconComponent, UiIconButtonDirective, UiPopoverComponent],
  host: { class: 'flex' }
})
export default class ColumnsMenuComponent {
  private page = inject(MapPageService);
  private host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private focusAfterRender = injectFocusAfterRender();
  private popover = viewChild(UiPopoverComponent);
  /** Always in the same order, whatever the table's is, so a column is where it was last time */
  protected columns = computed(() =>
    OPTIONAL_COLUMNS.map((id) => ({
      id,
      name: COLUMNS[id].name ?? COLUMNS[id].title,
      shown: this.page.shownColumns().includes(id)
    }))
  );
  protected shown = computed(() => this.page.tab() === 'laps' && this.page.lapsOpen() && this.page.laps().length > 0);
  protected readonly itemClass = menuItemClass;
  protected readonly separatorClass = menuSeparatorClass;
  protected readonly checkboxClass = checkboxClass;

  constructor() {
    // The button hides when the run's laps go (a new run), even with focus on it or in its popover, which holds the
    // focus while it's open. Focus then moves to View options, beside it, instead of dropping to <body>. This runs
    // before the button goes, while focus is still in it.
    effect(() => {
      if (this.shown()) return;
      if (untracked(() => this.popover()?.isOpen() || this.host.contains(document.activeElement)))
        this.focusAfterRender(() => document.querySelector<HTMLElement>('map-view-options button'));
    });
  }

  /** Shows or hides a column, which keeps its place in the table */
  protected toggle(column: OptionalColumn) {
    this.page.columns.update((columns) => columns.map(({ id, shown }) => ({ id, shown: id === column ? !shown : shown })));
    this.unsortHidden();
  }

  /** Goes back to the default columns, in their order in the table too */
  protected reset() {
    this.page.columns.set(DEFAULT_COLUMNS);
    this.unsortHidden();
  }

  /** Laps sorted by a hidden column would be in an order the table no longer explains: they go back to newest first */
  private unsortHidden() {
    const sorted = this.page.lapSort()?.column;
    if (this.page.columns().some(({ id, shown }) => id === sorted && !shown)) this.page.lapSort.set(null);
  }
}
