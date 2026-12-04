import { ChangeDetectionStrategy, Component, OnInit, inject, DestroyRef } from '@angular/core';
import Storage from 'src/services/storage.service';
import { graphTopicsOf, subscribeToBindings, TopicBinding } from 'src/utils/topic-bindings';
import { topics } from 'src/utils/topic.utils';
import { InfoBackgroundComponent } from '../info-background/info-background.component';
import HalfGaugeComponent from '../half-gauge/half-gauge.component';

@Component({
  selector: 'speed-display',
  templateUrl: './speed-display.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [InfoBackgroundComponent, HalfGaugeComponent]
})
export default class SpeedDisplayComponent implements OnInit {
  private destroyRef = inject(DestroyRef);
  private storage = inject(Storage);
  /** Every topic the card shows, listed once: its subscriptions and its graph link both come from this list. */
  private readonly bindings: TopicBinding[] = [
    {
      topic: topics.speed(),
      onValue: (value) => {
        this.speed = parseInt(value.values[0]);
      }
    }
  ];
  readonly graphTopics = graphTopicsOf(this.bindings);
  speed: number = 0;

  ngOnInit() {
    subscribeToBindings(this.storage, this.destroyRef, this.bindings);
  }
}
