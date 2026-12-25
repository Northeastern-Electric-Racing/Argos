import { Component, computed, inject, input, ChangeDetectionStrategy } from '@angular/core';
import Storage from 'src/services/storage.service';
import { topics } from 'src/utils/topic.utils';
import { InfoBackgroundComponent } from '../info-background/info-background.component';

import { DividerComponent } from '../divider/divider';
import TypographyComponent from '../typography/typography.component';
import VStackComponent from '../vstack/vstack.component';
import HStackComponent from '../hstack/hstack.component';

@Component({
  selector: 'latency-display',
  templateUrl: './latency-display.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [InfoBackgroundComponent, DividerComponent, TypographyComponent, VStackComponent, HStackComponent]
})
export default class LatencyDisplayComponent {
  private storage = inject(Storage);
  lowVal = input<number>(0);
  medVal = input<number>(50);
  highVal = input<number>(100);
  private readonly latencyTopic = this.storage.watch(
    () => topics.latency(),
    (raw) => parseInt(raw)
  );
  private readonly newLatencyTopic = this.storage.watch(
    () => topics.newLatency(),
    (raw) => parseInt(raw)
  );
  readonly latency = computed(() => this.latencyTopic() ?? 0);
  readonly newLatency = computed(() => this.newLatencyTopic() ?? 0);

  mapColor = (latency: number, medVal: number): string => {
    if (latency < (3 * medVal) / 4) {
      return '#53e400';
    }
    if (latency > (3 * medVal) / 4 && latency < (3 * medVal) / 2) {
      return 'yellow';
    }
    return 'red';
  };
}
