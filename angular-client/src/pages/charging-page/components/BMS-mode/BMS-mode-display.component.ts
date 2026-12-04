import { ChangeDetectionStrategy, Component, OnInit, inject, DestroyRef } from '@angular/core';
import Storage from 'src/services/storage.service';
import { graphTopicsOf, subscribeToBindings, TopicBinding } from 'src/utils/topic-bindings';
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
export default class BMSModeDisplayComponent implements OnInit {
  private destroyRef = inject(DestroyRef);
  private storage = inject(Storage);
  /** Every topic the card shows, listed once: its subscriptions and its graph link both come from this list. */
  private readonly bindings: TopicBinding[] = [
    {
      topic: topics.bmsMode(),
      onValue: (value) => {
        this.bmsMode = floatPipe(value.values[0]) as BMSMODE;
      }
    }
  ];
  readonly graphTopics = graphTopicsOf(this.bindings);
  bmsMode: BMSMODE = 1;

  private colorMap: { [key in BMSMODE]: string } = {
    [BMSMODE.DEFAULT]: 'grey',
    [BMSMODE.READY]: 'blue',
    [BMSMODE.CHARGING]: 'green',
    [BMSMODE.FAULTED]: 'red'
  };

  ngOnInit() {
    subscribeToBindings(this.storage, this.destroyRef, this.bindings);
  }

  getBMSModeString(): string {
    return BMSMODE[this.bmsMode];
  }

  getStatusColor(): string {
    return this.colorMap[this.bmsMode];
  }
}
