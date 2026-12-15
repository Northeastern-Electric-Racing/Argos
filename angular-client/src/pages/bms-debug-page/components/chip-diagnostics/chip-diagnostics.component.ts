import { Component, computed, inject, input, ChangeDetectionStrategy } from '@angular/core';
import Storage from 'src/services/storage.service';
import { graphTopicsOf, liveTopic } from 'src/utils/topic-bindings';
import { Chip } from 'src/utils/bms.utils';
import { topics } from 'src/utils/topic.utils';
import { InfoBackgroundComponent } from '../../../../components/info-background/info-background.component';

import { InfoValueDisplayComponent } from '../../../../components/info-value-dispaly/info-value-display.component';
import HStackComponent from 'src/components/hstack/hstack.component';
import VStackComponent from 'src/components/vstack/vstack.component';

@Component({
  selector: 'chip-diagnostics',
  templateUrl: './chip-diagnostics.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [InfoBackgroundComponent, InfoValueDisplayComponent, HStackComponent, VStackComponent]
})
export class ChipDiagnosticsComponent {
  private storage = inject(Storage);
  chip = input.required<Chip>();
  segment = input.required<number>();
  /** Every topic the card shows, listed once: what it shows and its graph link both come from this list. */
  private readonly live = {
    vRef: liveTopic(this.storage, () => topics.vref(this.segment(), this.chip())),
    vRes: liveTopic(this.storage, () => topics.vres(this.segment(), this.chip())),
    vAnalog: liveTopic(this.storage, () => topics.vAnalog(this.segment(), this.chip())),
    vDigital: liveTopic(this.storage, () => topics.vDigital(this.segment(), this.chip())),
    boardTemp: liveTopic(this.storage, () => topics.boardTemp(this.segment(), this.chip()))
  };
  graphTopics = computed(() => graphTopicsOf(Object.values(this.live)));
  // Simply formats: Chip (Alpha/Beta) Diagnostics
  readonly title = computed(() => `Chip ${Chip[this.chip()]} Diagnostics`);
  readonly vRef = this.live.vRef.value;
  readonly vRes = this.live.vRes.value;
  readonly vAnalog = this.live.vAnalog.value;
  readonly vDigital = this.live.vDigital.value;
  readonly boardTemp = this.live.boardTemp.value;
}
