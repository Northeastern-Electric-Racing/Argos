import { Component, computed, inject, ChangeDetectionStrategy } from '@angular/core';
import { topics } from 'src/utils/topic.utils';
import { floatPipe } from 'src/utils/pipes.utils';
import Storage from 'src/services/storage.service';
import { graphTopicsOf, liveTopic } from 'src/utils/topic-bindings';
import { InfoBackgroundComponent } from '../../../../components/info-background/info-background.component';
import BatteryInfoDesktopComponent from './battery-info-desktop/battery-info-desktop.component';
import BatteryInfoMobileComponent from './battery-info-mobile/battery-info-mobile.component';
import { injectIsMobile } from 'src/ui/layout/mobile';

@Component({
  selector: 'battery-info-display',
  templateUrl: './battery-info-display.html',
  imports: [InfoBackgroundComponent, BatteryInfoDesktopComponent, BatteryInfoMobileComponent],
  changeDetection: ChangeDetectionStrategy.Eager
})
export class BatteryInfoDisplayComponent {
  private storage = inject(Storage);
  /** Every topic the card shows, listed once: what it shows and its graph link both come from this list. */
  private readonly live = {
    packTemp: liveTopic(this.storage, () => topics.packTemp(), floatPipe),
    voltage: liveTopic(this.storage, () => topics.packVoltage()),
    stateOfCharge: liveTopic(this.storage, () => topics.stateOfCharge(), floatPipe),
    chargeCurrentLimit: liveTopic(this.storage, () => topics.chargeCurrentLimit(), floatPipe),
    dischargeCurrentLimit: liveTopic(this.storage, () => topics.dischargeCurrentLimit(), floatPipe)
  };
  readonly graphTopics = graphTopicsOf(Object.values(this.live));
  readonly voltage = computed(() => this.live.voltage.value() ?? 0);
  readonly packTemp = computed(() => this.live.packTemp.value() ?? 0);
  readonly stateOfCharge = computed(() => this.live.stateOfCharge.value() ?? 0);
  readonly chargeCurrentLimit = computed(() => this.live.chargeCurrentLimit.value() ?? 0);
  readonly dischargeCurrentLimit = computed(() => this.live.dischargeCurrentLimit.value() ?? 0);
  isMobile = injectIsMobile();
}
