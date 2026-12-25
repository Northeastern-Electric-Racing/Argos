import { ChangeDetectionStrategy, Component, computed, ElementRef, input, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ButtonComponent, ButtonVariant } from 'src/components/argos-button/argos-button.component';
import { UiInputDirective } from 'src/ui/field/field.directive';
import { injectFocusAfterRender } from 'src/ui/focus/focus-after-render';
import { UiIconComponent } from 'src/ui/icon/icon.component';
import { iconButtonClass } from 'src/ui/recipes/button';
import { numberInputClass } from 'src/ui/recipes/number-input';
import { cx, tw } from 'src/ui/recipes/tw';
import { UiSelectComponent } from 'src/ui/select/select.component';
import { seriesTitle } from '../graph-chart.utils';
import { Trigger, TriggerEdge } from '../trigger.utils';

const EDGES: Record<TriggerEdge, { now: string; to: string; then: string }> = {
  rising: { now: 'rises past', to: 'rise past', then: 'rose past' },
  falling: { now: 'falls past', to: 'fall past', then: 'fell past' }
};
/** Samples further apart than this around a crossing leave its time in enough doubt to say so. */
const WIDE_GAP_MS = 250;

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
const liveNumber = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** A length of time to a hundredth of a second: "7.42 s", "12 min 3.50 s". */
export function formatDuration(ms: number): string {
  const hundredths = Math.round(Math.abs(ms) / 10);
  const minutes = Math.floor(hundredths / 6_000);
  const seconds = `${((hundredths % 6_000) / 100).toFixed(2)} s`;
  return minutes ? `${minutes} min ${seconds}` : seconds;
}

export function describeShift(ms: number): string {
  return ms === 0 ? "Saved graph hasn't moved" : `Saved graph moved ${formatDuration(ms)} ${ms > 0 ? 'later' : 'earlier'}`;
}

/** The trigger's controls, as a sentence to fill in; while it waits, and once lined up, a line saying so instead. */
@Component({
  selector: 'trigger-bar',
  templateUrl: './trigger-bar.component.html',
  host: { class: 'block', role: 'group', 'aria-label': 'Start on trigger' },
  imports: [ButtonComponent, FormsModule, UiIconComponent, UiInputDirective, UiSelectComponent],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class TriggerBarComponent {
  trigger = input.required<Trigger>();

  protected readonly edges = [EDGES.rising.now, EDGES.falling.now];
  protected readonly levelClass = numberInputClass('sm');
  /** aria-disabled rather than disabled at either end, so stepping there doesn't drop keyboard focus. */
  protected readonly stepClass = cx(
    iconButtonClass('sm'),
    tw('aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-transparent')
  );
  private actionButton = viewChild.required<string, ElementRef<HTMLElement>>('actionButton', { read: ElementRef });
  private focusAfterRender = injectFocusAfterRender();

  protected titles = computed(() => this.trigger().signals().map(seriesTitle));
  protected title = computed(() => seriesTitle(this.trigger().key() ?? ''));
  protected edge = computed(() => EDGES[this.trigger().edge()]);
  protected settingUp = computed(() => !this.trigger().waiting() && !this.trigger().linedUp());

  /** Which saved crossing is chosen, and how far into the saved graph it is, when there are several to choose from. */
  protected crossing = computed(() => {
    const { crossings, chosen, savedCrossing, savedStart } = this.trigger();
    const at = savedCrossing();
    const count = crossings().length;
    if (!at || count < 2) return undefined;
    return { index: chosen(), count, text: `${chosen() + 1} of ${count}, ${formatDuration(at.time - savedStart())} in` };
  });

  /** What a screen reader hears as it changes. The live value is beside it, not in it. */
  protected status = computed(() => {
    const { waiting, linedUp, savedCrossing, signals, level, range, shiftMs } = this.trigger();
    const condition = (verb: string) => `${verb} ${number.format(level() ?? 0)}`;
    if (waiting()) return `Waiting for ${this.title()} to ${condition(this.edge().to)}`;
    const [live, saved] = [linedUp(), savedCrossing()];
    if (live && saved) {
      const gapMs = Math.max(live.gapMs, saved.gapMs);
      const doubt =
        gapMs > WIDE_GAP_MS ? ` The data has a ${formatDuration(gapMs)} gap there, so it may be that far off.` : '';
      return `Lined up where ${this.title()} ${condition(this.edge().then)}. ${describeShift(shiftMs())}.${doubt}`;
    }
    if (!signals().length) return 'None of the saved lines is plotted live, so there is nothing to trigger on.';
    if (level() === null) return 'Enter a level.';
    const saw = range();
    if (saved || !saw) return '';
    return `The saved graph never ${condition(this.edge().now)}. It goes from ${number.format(saw.min)} to ${number.format(saw.max)}.`;
  });

  protected liveValue = computed(() => {
    const { waiting, liveValue, level, edge } = this.trigger();
    const [value, at] = [liveValue(), level()];
    if (!waiting() || value === undefined || at === null) return undefined;
    const past = edge() === 'rising' ? value > at : value < at;
    return `now ${liveNumber.format(value)}${past ? ', already past: it has to go back first' : ''}`;
  });

  /** One button for each stage's way on or out, so keyboard focus stays on it as the stage changes. */
  protected action = computed((): { label: string; run: () => void; variant: ButtonVariant; disabled?: boolean } => {
    const { waiting, linedUp, savedCrossing, signals, arm, cancel, putBack } = this.trigger();
    if (waiting()) return { label: 'Cancel', run: cancel, variant: 'tonal' };
    if (linedUp()) return { label: 'Put back', run: putBack, variant: 'tonal' };
    return { label: 'Arm trigger', run: arm, variant: 'secondary', disabled: !savedCrossing() || !signals().length };
  });

  /** Arms from the level field, or goes on to the next live crossing: either control may go, so focus moves on. */
  protected startFrom(start: () => void): void {
    start();
    if (this.trigger().waiting()) {
      this.focusAfterRender(() => this.actionButton().nativeElement.querySelector('button'));
    }
  }
  protected next = () => this.startFrom(this.trigger().next);

  protected setTitle(title: string): void {
    this.trigger().key.set(this.trigger().signals()[this.titles().indexOf(title)]);
  }

  protected setEdge(words: string): void {
    this.trigger().edge.set(words === EDGES.falling.now ? 'falling' : 'rising');
  }
}
