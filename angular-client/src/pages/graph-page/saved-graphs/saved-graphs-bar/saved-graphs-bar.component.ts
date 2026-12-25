import { ChangeDetectionStrategy, Component, computed, ElementRef, inject, input, output } from '@angular/core';
import { ButtonComponent } from 'src/components/argos-button/argos-button.component';
import { injectFocusAfterRender } from 'src/ui/focus/focus-after-render';
import { UiIconComponent } from 'src/ui/icon/icon.component';
import { cx, tw } from 'src/ui/recipes/tw';
import { OpenSavedGraph, OpenSavedGraphs } from '../open-saved-graphs';

const chipButton = tw(
  'flex min-h-6.5 cursor-pointer items-center border-0 bg-transparent font-sans text-xs leading-control hover:bg-fg/8 focus-visible:focus-ring focus-visible:-outline-offset-2 max-md:min-h-8'
);
const classes = {
  /** Wraps on a wide screen; scrolls sideways on a phone, to leave the plot its height. */
  row: tw('flex flex-wrap items-center gap-1.5 max-md:flex-nowrap max-md:overflow-x-auto'),
  chip: tw('flex max-w-70 shrink-0 overflow-hidden rounded-sm border border-solid border-border bg-surface-2'),
  /** Off reads apart from on by its fill and, for a graph, its icon, as well as its text's shade. */
  name: cx(chipButton, tw('gap-1.5 truncate px-2 text-fg-muted aria-pressed:bg-surface-3 aria-pressed:text-fg')),
  close: cx(chipButton, tw('w-6 justify-center p-0 text-fg-muted hover:text-fg max-md:w-8')),
  swatch: tw('size-2.5 shrink-0 rounded-full')
};

const count = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const megabytes = new Intl.NumberFormat('en-US', { style: 'unit', unit: 'megabyte', maximumFractionDigits: 1 });
const time = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'medium' });

/** The saved graphs open over a graph: which show, which of their topics, and how they are lined up. */
@Component({
  selector: 'saved-graphs-bar',
  templateUrl: './saved-graphs-bar.component.html',
  host: { class: 'block' },
  imports: [ButtonComponent, UiIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export default class SavedGraphsBarComponent {
  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private focusAfterRender = injectFocusAfterRender();
  protected readonly classes = classes;

  saved = input.required<OpenSavedGraphs>();
  /** Whether live data is plotting over them, which their starts then follow. */
  live = input(false);
  /** The color each saved line is drawn in, by its key ("<topic> <index>"). */
  topicColors = input<ReadonlyMap<string, string>>(new Map());
  /** Asks for the saved graphs' starts to be lined up with the latest live data. */
  restart = output<void>();
  /** The last graph was closed, and this bar's buttons with it, so the focus needs a new place. */
  allClosed = output<void>();

  protected readonly allTopics = computed(() => this.saved().shownTopics().size >= this.saved().topics().length);
  protected readonly total = computed(() => {
    const graphs = this.saved().graphs();
    const points = graphs.reduce((sum, graph) => sum + graph.points, 0);
    const bytes = graphs.reduce((sum, graph) => sum + graph.bytes, 0);
    const label = graphs.length === 1 ? 'graph' : 'graphs';
    return `${graphs.length} ${label}, ${count.format(points)} points, ${megabytes.format(bytes / 1e6)}`;
  });

  protected onRestart = () => this.restart.emit();
  protected toggleOwnTimes = () => this.saved().atOwnTimes.update((own) => !own);

  protected toggleAllTopics(): void {
    const { topics, showTopics } = this.saved();
    showTopics(this.allTopics() ? topics().slice(0, 1) : topics());
  }

  protected closeAll = () => {
    this.saved().closeAll();
    this.allClosed.emit();
  };

  /** Closes the graph at `index`; its button goes with it, so the one that takes its place gets the focus. */
  protected close(id: number, index: number): void {
    this.saved().close(id);
    if (!this.saved().graphs().length) return this.allClosed.emit();
    this.focusAfterRender(() => {
      const buttons = this.host.nativeElement.querySelectorAll<HTMLElement>('[data-close]');
      return buttons[Math.min(index, buttons.length - 1)];
    });
  }

  /** The swatch's color for a topic whose lines are in it. */
  protected topicColor(topic: string): string | undefined {
    const { shownTopics, coloredByGraph } = this.saved();
    return shownTopics().has(topic) && !coloredByGraph() ? this.topicColors().get(`${topic} 0`) : undefined;
  }

  /** A topic's last two parts, which tell the topics of a graph apart. */
  protected shortName = (topic: string) => topic.split('/').slice(-2).join('/');

  protected describe({ name, points, bytes, span }: OpenSavedGraph): string {
    const taken = span ? `, ${time.format(span.min)} to ${time.format(span.max)}` : '';
    return `${name}: ${points.toLocaleString('en-US')} points, ${megabytes.format(bytes / 1e6)}${taken}`;
  }
}
