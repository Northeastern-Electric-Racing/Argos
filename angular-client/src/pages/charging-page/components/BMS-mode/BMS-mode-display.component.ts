import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import Storage from 'src/services/storage.service';
import { graphTopicsOf, liveTopic } from 'src/utils/topic-bindings';
import { topics } from 'src/utils/topic.utils';
import { floatPipe } from 'src/utils/pipes.utils';
import { InfoBackgroundComponent } from '../../../../components/info-background/info-background.component';
import TypographyComponent from 'src/components/typography/typography.component';
import VStackComponent from 'src/components/vstack/vstack.component';

enum BMSMODE {
  DEFAULT = 0,
  READY = 1,
  CHARGING = 2,
  FAULTED = 3
}

@Component({
  selector: 'bms-mode-display',
  templateUrl: './BMS-mode-display.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [InfoBackgroundComponent, TypographyComponent, VStackComponent]
})
export default class BMSModeDisplayComponent {
  private storage = inject(Storage);
  private readonly bmsModeTopic = liveTopic(
    this.storage,
    () => topics.bmsMode(),
    (raw) => floatPipe(raw) as BMSMODE
  );
  readonly graphTopics = graphTopicsOf([this.bmsModeTopic]);
  readonly bmsMode = computed(() => this.bmsModeTopic.value() ?? BMSMODE.READY);

  private colorMap: { [key in BMSMODE]: string } = {
    [BMSMODE.DEFAULT]: 'grey',
    [BMSMODE.READY]: 'blue',
    [BMSMODE.CHARGING]: 'green',
    [BMSMODE.FAULTED]: 'red'
  };

  getBMSModeString(): string {
    return BMSMODE[this.bmsMode()];
  }

  getStatusColor(): string {
    return this.colorMap[this.bmsMode()];
  }
}
