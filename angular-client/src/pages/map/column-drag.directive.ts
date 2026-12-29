import { Directive, ElementRef, inject, signal } from '@angular/core';
import { injectFocusAfterRender } from 'src/ui/focus/focus-after-render';
import { OptionalColumn, isOptional } from './laps-columns';
import { MapPageService } from './map-page.service';

/**
 * Reorders the laps table's columns by dragging their titles. It goes on the title row; each title names its column in
 * data-column, and those that move are draggable. As in Grafana's tables, only an edge of the place it would land shows
 * until the drop, and then the whole column moves. From the keyboard, Shift and an arrow move a focused title's column
 * a place.
 *
 * It's the browser's own drag and drop, not the CDK's, which shuffles its items as they're dragged over: the titles
 * would leave the values under them behind.
 */
@Directive({
  selector: '[mapColumnDrag]',
  exportAs: 'mapColumnDrag',
  host: {
    '(dragstart)': 'start($event)',
    '(dragover)': 'over($event)',
    '(dragleave)': 'leave($event)',
    '(drop)': 'drop($event)',
    '(dragend)': 'end()',
    '(keydown.shift.arrowleft)': 'step($event, -1)',
    '(keydown.shift.arrowright)': 'step($event, 1)'
  }
})
export class ColumnDragDirective {
  private page = inject(MapPageService);
  private host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private focusAfterRender = injectFocusAfterRender();
  readonly dragged = signal<OptionalColumn | null>(null);
  // The column under the pointer, whose place the dragged one takes
  private target = signal<OptionalColumn | null>(null);

  /** The edge of `column` the dragged one would land on, if it's over it: past it if it comes from before it */
  edge(column: string): 'before' | 'after' | null {
    const [dragged, target] = [this.dragged(), this.target()];
    if (!dragged || target !== column) return null;
    const order = this.page.columns().map(({ id }) => id);
    return order.indexOf(dragged) < order.indexOf(target) ? 'after' : 'before';
  }

  protected start(event: DragEvent) {
    const column = this.columnAt(event);
    if (!column) return;
    this.dragged.set(column);
    if (!event.dataTransfer) return;
    event.dataTransfer.setData('text/plain', column);
    // Or the pointer shows a copy's plus
    event.dataTransfer.effectAllowed = 'move';
  }

  protected over(event: DragEvent) {
    const column = this.columnAt(event);
    this.target.set(this.dragged() && column !== this.dragged() ? column : null);
    // The browser only lets go over a place that takes this event
    if (this.target()) event.preventDefault();
  }

  protected leave(event: DragEvent) {
    if (!this.host.contains(event.relatedTarget as Node | null)) this.target.set(null);
  }

  protected drop(event: DragEvent) {
    const [dragged, target] = [this.dragged(), this.target()];
    if (!dragged || !target) return;
    event.preventDefault();
    this.page.moveColumn(dragged, target);
  }

  protected end() {
    this.dragged.set(null);
    this.target.set(null);
  }

  protected step(event: Event, places: number) {
    const column = this.columnAt(event);
    const shown = this.page.shownColumns();
    const target = column && shown[shown.indexOf(column) + places];
    if (!target) return;
    // Or the table scrolls sideways too
    event.preventDefault();
    this.page.moveColumn(column, target);
    // Moving a title in the page takes the focus off it
    this.focusAfterRender(() => event.target as HTMLElement);
  }

  // # and Time name theirs too, to be sorted by, but keep their places
  private columnAt({ target }: Event): OptionalColumn | null {
    const element = target instanceof Element ? target : (target as Node).parentElement;
    const column = element?.closest<HTMLElement>('[data-column]')?.dataset['column'];
    return column && isOptional(column) ? column : null;
  }
}
