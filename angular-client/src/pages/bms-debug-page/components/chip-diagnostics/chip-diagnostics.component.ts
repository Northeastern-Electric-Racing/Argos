import { Component, computed, effect, inject, input, OnInit, DestroyRef, ChangeDetectionStrategy } from '@angular/core';
import { Subject } from 'rxjs';
import Storage from 'src/services/storage.service';
import { graphTopicsOf, subscribeToBindings, TopicBinding } from 'src/utils/topic-bindings';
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
export class ChipDiagnosticsComponent implements OnInit {
  private destroyRef = inject(DestroyRef);
  /** Emits when the inputs change, ending the subscriptions made for the previous ones. */
  private dataChange$ = new Subject<void>();
  private storage = inject(Storage);
  chip = input.required<Chip>();
  segment = input.required<number>();
  /** Every topic the card shows, listed once: its subscriptions and its graph link both come from this list. */
  private bindings = computed<TopicBinding[]>(() => {
    const segment = this.segment();
    const chip = this.chip();
    return [
      { topic: topics.vref(segment, chip), onValue: (data) => (this.vRef = parseFloat(data.values[0])) },
      { topic: topics.vres(segment, chip), onValue: (data) => (this.vRes = parseFloat(data.values[0])) },
      { topic: topics.vAnalog(segment, chip), onValue: (data) => (this.vAnalog = parseFloat(data.values[0])) },
      { topic: topics.vDigital(segment, chip), onValue: (data) => (this.vDigital = parseFloat(data.values[0])) },
      { topic: topics.boardTemp(segment, chip), onValue: (data) => (this.boardTemp = parseFloat(data.values[0])) }
    ];
  });
  graphTopics = computed(() => graphTopicsOf(this.bindings()));
  title!: string;
  vRef: number | undefined;
  vRes: number | undefined;
  vAnalog: number | undefined;
  vDigital: number | undefined;
  boardTemp: number | undefined;
  constructor() {
    effect(() => {
      this.dataChange$.next();
      this.resetValues();
      subscribeToBindings(this.storage, this.destroyRef, this.bindings(), this.dataChange$);
    });
  }

  ngOnInit(): void {
    // Simply formats: Chip (Alpha/Beta) Diagnostics
    this.title = `Chip ${Chip[this.chip()]} Diagnostics`;
  }

  resetValues() {
    this.vRef = undefined;
    this.vRes = undefined;
    this.vAnalog = undefined;
    this.vDigital = undefined;
    this.boardTemp = undefined;
  }
}
