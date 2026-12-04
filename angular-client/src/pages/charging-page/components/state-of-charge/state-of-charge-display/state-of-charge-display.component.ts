import { Component, OnInit, inject, DestroyRef, ChangeDetectionStrategy } from '@angular/core';
import Storage from 'src/services/storage.service';
import { graphTopicsOf, subscribeToBindings, TopicBinding } from 'src/utils/topic-bindings';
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
export default class StateOfChargeDisplayComponent implements OnInit {
  private destroyRef = inject(DestroyRef);
  private storage = inject(Storage);
  /** Every topic the card shows, listed once: its subscriptions and its graph link both come from this list. */
  private readonly bindings: TopicBinding[] = [
    {
      topic: topics.stateOfCharge(),
      onValue: (value) => {
        this.stateOfCharge = floatPipe(value.values[0]);
      }
    }
  ];
  readonly graphTopics = graphTopicsOf(this.bindings);
  stateOfCharge: number = 0;

  ngOnInit() {
    subscribeToBindings(this.storage, this.destroyRef, this.bindings);
  }
}
