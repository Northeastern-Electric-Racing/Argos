import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { ButtonComponent } from 'src/components/argos-button/argos-button.component';
import { UiIconComponent } from 'src/ui/icon/icon.component';
import { SavedChartDraw } from '../../graph/saved-chart.utils';
import { SavedGraphsService } from '../saved-graphs.service';

/** The saved graphs open on the graph: their colors, to hide or close each, and how much of their data is on screen. */
@Component({
  selector: 'open-graphs-bar',
  templateUrl: './open-graphs-bar.component.html',
  host: { class: 'flex flex-wrap items-center gap-1.5 text-xs text-fg' },
  imports: [ButtonComponent, UiIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class OpenGraphsBarComponent {
  private service = inject(SavedGraphsService);
  /** The saved lines' last redraw. */
  draw = input<SavedChartDraw>();
  /** Whether each graph's lines have its own color, to show beside its name (see colorByGraph). */
  colored = input(false);
  /** Offers to line the graphs' starts up with now, for a live Run about to start. */
  live = input(false);
  startFromNow = output();

  protected readonly graphs = this.service.open;

  protected readonly detail = computed(() => {
    if (this.graphs().some(({ reader }) => reader.failed())) return 'Some saved data could not be read';
    const { drawn, saved } = this.draw() ?? { drawn: 0, saved: 0 };
    if (saved === 0 || this.graphs().every(({ hidden }) => hidden)) return '';
    if (drawn >= saved) return 'Every saved point shown';
    const each = Math.max(2, Math.round(saved / Math.max(1, drawn)));
    return `About 1 in ${each.toLocaleString('en-US')} points shown, peaks kept. Zoom in for all.`;
  });

  protected toggle(id: number): void {
    this.service.toggleHidden(id);
  }

  protected close(id: number): void {
    this.service.closeGraph(id);
  }

  protected readonly onStartFromNow = () => this.startFromNow.emit();
}
