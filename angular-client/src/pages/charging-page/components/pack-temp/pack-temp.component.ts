import { Component, computed, inject, ChangeDetectionStrategy } from '@angular/core';
import Storage from 'src/services/storage.service';
import { graphTopicsOf } from 'src/utils/topic-bindings';
import { topics } from 'src/utils/topic.utils';
import { floatPipe } from 'src/utils/pipes.utils';
import { InfoBackgroundComponent } from '../../../../components/info-background/info-background.component';
import TypographyComponent from 'src/components/typography/typography.component';
import ThermometerComponent from 'src/components/thermometer/thermometer.component';
import HStackComponent from 'src/components/hstack/hstack.component';

@Component({
  selector: 'pack-temp',
  templateUrl: './pack-temp.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [InfoBackgroundComponent, TypographyComponent, ThermometerComponent, HStackComponent]
})
export default class PackTempComponent {
  private storage = inject(Storage);
  private readonly packTempTopic = this.storage.watch(() => topics.packTemp(), floatPipe);
  readonly graphTopics = graphTopicsOf([this.packTempTopic]);
  readonly packTemp = computed(() => this.packTempTopic() ?? 0);
}
