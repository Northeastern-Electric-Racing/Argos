import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ButtonComponent } from 'src/components/argos-button/argos-button.component';
import { UiIconButtonDirective } from 'src/ui/button/button.directive';
import { UiIconComponent } from 'src/ui/icon/icon.component';
import { UiSelectComponent } from 'src/ui/select/select.component';
import { SavedGraphsService } from './saved-graphs.service';

const ALL_TOPICS = 'All Topics';

/** The saved graphs open over the graph: which line is whose, one to highlight, and how they are lined up. */
@Component({
  selector: 'open-graphs-bar',
  templateUrl: './open-graphs-bar.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ButtonComponent, FormsModule, UiIconButtonDirective, UiIconComponent, UiSelectComponent],
  host: { class: 'block' }
})
export class OpenGraphsBarComponent {
  protected readonly saved = inject(SavedGraphsService);
  /** Starts the live lines over at the open graphs' start; only given in real time. */
  restartLive = input<() => void>();

  /** Whose clock the time axis shows, once graphs from different times are drawn together. */
  protected readonly clock = computed(() => {
    const [first, ...rest] = this.saved.open();
    if (!this.saved.liningUp() || this.saved.onScreen() || !rest.length) return null;
    return first.graph.name;
  });

  protected readonly topicOptions = computed(() => [ALL_TOPICS, ...this.saved.topics()]);
  protected readonly topic = computed(() => this.saved.topics().find((topic) => topic === this.saved.topic()) ?? ALL_TOPICS);

  protected setTopic(topic: string): void {
    this.saved.topic.set(topic === ALL_TOPICS ? undefined : topic);
  }

  protected toggleLiningUp = () => this.saved.liningUp.update((on) => !on);
  protected toggleColoring = () => this.saved.coloringByGraph.update((on) => !on);
}
