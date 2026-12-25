import { Component, computed, inject, ChangeDetectionStrategy } from '@angular/core';
import { topics } from 'src/utils/topic.utils';
import { floatPipe } from 'src/utils/pipes.utils';
import Storage from 'src/services/storage.service';
import { graphTopicsOf } from 'src/utils/topic-bindings';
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
    packTemp: this.storage.watch(() => topics.packTemp(), floatPipe),
    voltage: this.storage.watch(() => topics.packVoltage(), parseFloat),
    stateOfCharge: this.storage.watch(() => topics.stateOfCharge(), floatPipe),
    chargeCurrentLimit: this.storage.watch(() => topics.chargeCurrentLimit(), floatPipe),
    dischargeCurrentLimit: this.storage.watch(() => topics.dischargeCurrentLimit(), floatPipe)
  };
  readonly graphTopics = graphTopicsOf(Object.values(this.live));
  readonly voltage = computed(() => this.live.voltage() ?? 0);
  readonly packTemp = computed(() => this.live.packTemp() ?? 0);
  readonly stateOfCharge = computed(() => this.live.stateOfCharge() ?? 0);
  readonly chargeCurrentLimit = computed(() => this.live.chargeCurrentLimit() ?? 0);
  readonly dischargeCurrentLimit = computed(() => this.live.dischargeCurrentLimit() ?? 0);
  isMobile = injectIsMobile();
}
