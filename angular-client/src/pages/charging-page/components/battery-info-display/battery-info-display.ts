import { Component, OnInit, inject, DestroyRef, ChangeDetectionStrategy } from '@angular/core';
import { topics } from 'src/utils/topic.utils';
import { floatPipe } from 'src/utils/pipes.utils';
import Storage from 'src/services/storage.service';
import { graphTopicsOf, subscribeToBindings, TopicBinding } from 'src/utils/topic-bindings';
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
export class BatteryInfoDisplayComponent implements OnInit {
  private destroyRef = inject(DestroyRef);
  private storage = inject(Storage);
  /** Every topic the card shows, listed once: its subscriptions and its graph link both come from this list. */
  private readonly bindings: TopicBinding[] = [
    {
      topic: topics.packTemp(),
      onValue: (value) => {
        this.packTemp = floatPipe(value.values[0]);
      }
    },
    {
      topic: topics.packVoltage(),
      onValue: (value) => {
        this.voltage = parseFloat(value.values[0]);
      }
    },
    {
      topic: topics.stateOfCharge(),
      onValue: (value) => {
        this.stateOfCharge = floatPipe(value.values[0]);
      }
    },
    {
      topic: topics.chargeCurrentLimit(),
      onValue: (value) => {
        this.chargeCurrentLimit = floatPipe(value.values[0]);
      }
    },
    {
      topic: topics.dischargeCurrentLimit(),
      onValue: (value) => {
        this.dischargeCurrentLimit = floatPipe(value.values[0]);
      }
    }
  ];
  readonly graphTopics = graphTopicsOf(this.bindings);
  voltage: number = 0;
  packTemp: number = 0;
  stateOfCharge: number = 0;
  chargeCurrentLimit: number = 0;
  dischargeCurrentLimit: number = 0;
  isMobile = injectIsMobile();

  ngOnInit() {
    subscribeToBindings(this.storage, this.destroyRef, this.bindings);
  }
}
