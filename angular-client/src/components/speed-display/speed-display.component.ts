import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import Storage from 'src/services/storage.service';
import { graphTopicsOf, liveTopic } from 'src/utils/topic-bindings';
import { topics } from 'src/utils/topic.utils';
import { InfoBackgroundComponent } from '../info-background/info-background.component';
import HalfGaugeComponent from '../half-gauge/half-gauge.component';

@Component({
  selector: 'speed-display',
  templateUrl: './speed-display.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [InfoBackgroundComponent, HalfGaugeComponent]
})
export default class SpeedDisplayComponent {
  private storage = inject(Storage);
  private readonly speedTopic = liveTopic(
    this.storage,
    () => topics.speed(),
    (raw) => parseInt(raw)
  );
  readonly graphTopics = graphTopicsOf([this.speedTopic]);
  readonly speed = computed(() => this.speedTopic.value() ?? 0);
}
