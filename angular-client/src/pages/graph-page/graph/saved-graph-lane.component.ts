import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { UiIconComponent } from 'src/ui/icon/icon.component';
import { SavedSeries } from './saved-chart.utils';
import { describeShift, formatShift, MAX_SHIFT_MS, PlotView, spanInView } from './saved-shift.utils';

/** The keys that nudge the saved graph, by how many ms; Shift takes an arrow ten times as far. */
const NUDGES: Partial<Record<string, number>> = {
  ArrowLeft: -100,
  ArrowDown: -100,
  ArrowRight: 100,
  ArrowUp: 100,
  PageDown: -10_000,
  PageUp: 10_000
};

/**
 * The saved graph's lane: a strip as wide as the plot, on its time axis, with a bar where the saved graph runs and the
 * graph's shift. A slider for the keyboard and screen readers; the graph, which has the time axis, does the dragging.
 */
@Component({
  selector: 'saved-graph-lane',
  templateUrl: './saved-graph-lane.component.html',
  imports: [UiIconComponent],
  host: {
    // touch-none: a finger drags the saved graph rather than scrolling the page
    class:
      'group relative block h-6 flex-none touch-none overflow-hidden rounded-xs bg-surface-1 select-none focus-visible:focus-ring max-md:h-8',
    '[class]': 'held() ? "cursor-grabbing" : "cursor-grab"',
    '[style.margin-left.px]': 'view().left',
    '[style.width.px]': 'view().right - view().left',
    title:
      'Drag to line the saved graph up with the live data. Arrow keys move it 0.1 s (1 s with shift), Page Up and Page Down 10 s. Double-click to put it back.',
    role: 'slider',
    tabindex: '0',
    'aria-label': 'Saved graph shift',
    '[attr.aria-valuemin]': '-maxSeconds',
    '[attr.aria-valuemax]': 'maxSeconds',
    '[attr.aria-valuenow]': 'shift() / 1000',
    '[attr.aria-valuetext]': 'description()',
    '(keydown)': 'onKeydown($event)'
  },
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class SavedGraphLaneComponent {
  savedGraph = input.required<readonly SavedSeries[]>();
  /** How far the saved graph is slid, in ms (later for positive). */
  shift = input.required<number>();
  view = input.required<PlotView>();
  /** Whether a pointer has hold of the saved graph. */
  held = input(false);
  /** How far a key press moves the saved graph, in ms. */
  nudge = output<number>();

  readonly maxSeconds = MAX_SHIFT_MS / 1000;
  readonly label = computed(() => formatShift(this.shift()));
  readonly description = computed(() => describeShift(this.shift()));
  /** From the saved graph's first sample to its last, over all its lines. */
  private readonly span = computed(() => ({
    min: Math.min(...this.savedGraph().map(({ times }) => times[0] ?? Infinity)),
    max: Math.max(...this.savedGraph().map(({ times }) => times.at(-1) ?? -Infinity))
  }));
  readonly bar = computed(() => {
    const { min, max } = this.span();
    return spanInView({ min: min + this.shift(), max: max + this.shift() }, this.view());
  });

  onKeydown(event: KeyboardEvent): void {
    const nudge = NUDGES[event.key];
    if (nudge === undefined) return;
    event.preventDefault();
    this.nudge.emit(event.shiftKey && Math.abs(nudge) < 1000 ? nudge * 10 : nudge);
  }
}
