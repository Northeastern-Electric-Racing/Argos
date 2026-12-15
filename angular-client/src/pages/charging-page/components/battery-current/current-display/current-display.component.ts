import { Component, computed, inject, ChangeDetectionStrategy } from '@angular/core';
import Storage from 'src/services/storage.service';
import { graphTopicsOf, liveTopic } from 'src/utils/topic-bindings';
import { topics } from 'src/utils/topic.utils';
import { InfoBackgroundComponent } from '../../../../../components/info-background/info-background.component';
import TypographyComponent from 'src/components/typography/typography.component';

@Component({
  selector: 'current-display',
  templateUrl: './current-display.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [InfoBackgroundComponent, TypographyComponent]
})
export default class CurrentDisplayComponent {
  private storage = inject(Storage);
  private readonly currentTopic = liveTopic(this.storage, () => topics.current());
  readonly graphTopics = graphTopicsOf([this.currentTopic]);
  readonly amps = computed(() => this.currentTopic.value() ?? 0);
}
