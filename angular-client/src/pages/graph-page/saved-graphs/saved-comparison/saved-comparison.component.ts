import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  output,
  signal
} from '@angular/core';
import { ButtonComponent } from 'src/components/argos-button/argos-button.component';
import { UiIconButtonDirective } from 'src/ui/button/button.directive';
import { UiInputDirective } from 'src/ui/field/field.directive';
import { injectFocusAfterRender } from 'src/ui/focus/focus-after-render';
import { UiIconComponent } from 'src/ui/icon/icon.component';
import { numberInputClass } from 'src/ui/recipes/number-input';
import { segmentedClasses } from 'src/ui/recipes/segmented';
import { tableClass } from 'src/ui/recipes/table';
import { SavedGraph, seriesKey } from 'src/utils/saved-graph.utils';
import { OpenGraph, OverlayTopic, SavedOverlay } from '../saved-overlay';

/** How long detail takes to arrive before the table says so; most does sooner, and would only flicker. */
const SLOW_MS = 250;
const valueFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
const countFormat = new Intl.NumberFormat('en-US');

/**
 * The open saved graphs as a table under the plot, which is also its legend: a row per graph and a column per topic,
 * holding each line's saved value under the pointer. A topic's header shows or hides it in every graph.
 */
@Component({
  selector: 'saved-comparison',
  templateUrl: './saved-comparison.component.html',
  host: { class: 'block' },
  imports: [ButtonComponent, UiIconButtonDirective, UiIconComponent, UiInputDirective],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export default class SavedComparisonComponent {
  overlay = input.required<SavedOverlay>();
  /** Whether live data is plotted, which the graphs can be lined up with from now. */
  live = input(false);
  startNow = output<void>();
  private host: HTMLElement = inject(ElementRef).nativeElement;
  private focusAfterRender = injectFocusAfterRender();

  protected readonly segmented = segmentedClasses;
  protected readonly tableClass = tableClass('sm');
  protected readonly shiftInputClass = numberInputClass('xs');

  protected readonly allShown = computed(() =>
    this.overlay()
      .topics()
      .every(({ shown }) => shown)
  );

  private readonly slow = signal(false);

  constructor() {
    effect((onCleanup) => {
      if (!this.overlay().loading()) return;
      const timer = setTimeout(() => this.slow.set(true), SLOW_MS);
      onCleanup(() => {
        clearTimeout(timer);
        this.slow.set(false);
      });
    });
  }

  protected readonly status = computed(() => {
    const { everyPoint, holding, saved } = this.overlay().detail();
    const problem = this.overlay().problem();
    if (problem) return `Showing less detail: ${problem}. Trying again…`;
    if (saved === 0) return 'Every topic is hidden';
    const amount = `${countFormat.format(holding)} of ${countFormat.format(saved)} points loaded`;
    if (this.slow()) return `Loading detail… · ${amount}`;
    return `${everyPoint ? 'Every saved point in view' : 'Thinned to the screen; zoom in for every point'} · ${amount}`;
  });

  /** The rows, with each topic's value under the pointer. */
  protected readonly rows = computed(() => {
    const overlay = this.overlay();
    const readout = overlay.readout();
    return overlay.graphs().map((open) => ({
      open,
      cells: overlay.topics().map((topic) => {
        const line = open.graph.lines.find((each) => seriesKey(each) === topic.key);
        const point = line && readout.get(line.id);
        return {
          key: topic.key,
          text: !line ? '—' : point ? valueFormat.format(point.y) : '',
          time: point ? new Date(point.x).toLocaleString('en-US') : ''
        };
      })
    }));
  });

  /** The last part of a topic, which tells most apart, with which value it is when there are several. */
  protected shortName({ key, topic }: OverlayTopic): string {
    const name = topic.slice(topic.lastIndexOf('/') + 1);
    return key.endsWith(' 0') ? name : `${name} ${key.slice(key.lastIndexOf(' ') + 1)}`;
  }

  protected describe({ name, source, savedAt }: SavedGraph): string {
    return `${name} (${source}, saved ${new Date(savedAt).toLocaleString('en-US')})`;
  }

  protected toggleAll = (): void => this.overlay().showTopics(!this.allShown());

  protected emitStartNow = (): void => this.startNow.emit();

  /** Closes a row's graph, moving focus to the next row's button (or the last one's), as this one goes. */
  protected onClose({ graph }: OpenGraph, index: number): void {
    this.overlay().close(graph.id);
    this.focusAfterRender(() => {
      const buttons = this.host.querySelectorAll<HTMLElement>('[data-close-graph]');
      return buttons[Math.min(index, buttons.length - 1)];
    });
  }

  protected onShift({ graph }: OpenGraph, event: Event): void {
    const seconds = (event.target as HTMLInputElement).valueAsNumber;
    this.overlay().nudge(graph.id, Number.isFinite(seconds) ? Math.round(seconds * 1000) : 0);
  }
}
