import { Component, computed, inject, ChangeDetectionStrategy } from '@angular/core';
import Storage from 'src/services/storage.service';
import { graphTopicsOf, liveTopic } from 'src/utils/topic-bindings';
import { topics } from 'src/utils/topic.utils';
import { floatPipe } from 'src/utils/pipes.utils';
import { InfoBackgroundComponent } from '../../../../../components/info-background/info-background.component';
import { BatteryPercentageComponent } from '../../../../../components/battery-percentage/battery-percentage.component';
import TypographyComponent from 'src/components/typography/typography.component';
import HStackComponent from 'src/components/hstack/hstack.component';

@Component({
  selector: 'state-of-charge-display',
  templateUrl: './state-of-charge-display.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [InfoBackgroundComponent, BatteryPercentageComponent, TypographyComponent, HStackComponent]
})
export default class StateOfChargeDisplayComponent {
  private storage = inject(Storage);
  private readonly stateOfChargeTopic = liveTopic(this.storage, () => topics.stateOfCharge(), floatPipe);
  readonly graphTopics = graphTopicsOf([this.stateOfChargeTopic]);
  readonly stateOfCharge = computed(() => this.stateOfChargeTopic.value() ?? 0);
}
