import { Component, OnInit, computed, inject, DestroyRef, ChangeDetectionStrategy } from '@angular/core';
import Storage from 'src/services/storage.service';
import { graphTopicsOf, liveTopic, subscribeToBindings, TopicBinding } from 'src/utils/topic-bindings';
import { decimalPipe } from 'src/utils/pipes.utils';
import { GraphData } from 'src/utils/types.utils';
import { topics } from 'src/utils/topic.utils';
import { InfoBackgroundComponent } from '../../../../../components/info-background/info-background.component';

import { DividerComponent } from '../../../../../components/divider/divider';
import HighLowCellMobileComponent from './high-low-cell-mobile/high-low-cell-mobile.component';
import HighLowCellGraphComponent from '../high-low-cell-graph/high-low-cell-graph.component';
import TypographyComponent from 'src/components/typography/typography.component';
import VStackComponent from 'src/components/vstack/vstack.component';
import HStackComponent from 'src/components/hstack/hstack.component';

@Component({
  selector: 'high-low-cell-display',
  templateUrl: './high-low-cell-display.component.html',
  imports: [
    InfoBackgroundComponent,
    DividerComponent,
    HighLowCellMobileComponent,
    HighLowCellGraphComponent,
    TypographyComponent,
    VStackComponent,
    HStackComponent
  ],
  changeDetection: ChangeDetectionStrategy.Eager,
  host: {
    '(window:resize)': 'onResize()'
  }
})
export default class HighLowCellDisplayComponent implements OnInit {
  private destroyRef = inject(DestroyRef);
  private storage = inject(Storage);
  /** Every topic the card shows, listed once: what it shows and its graph link both come from this list. */
  private readonly live = {
    lowCellVoltage: liveTopic(
      this.storage,
      () => topics.lowVoltsValue(),
      (raw) => decimalPipe(raw, 3)
    ),
    highCellVoltage: liveTopic(
      this.storage,
      () => topics.highVoltsValue(),
      (raw) => decimalPipe(raw, 3)
    )
  };
  readonly graphTopics = graphTopicsOf(Object.values(this.live));
  readonly lowCellVoltage = computed(() => this.live.lowCellVoltage.value() ?? 0);
  readonly highCellVoltage = computed(() => this.live.highCellVoltage.value() ?? 0);
  readonly delta = computed(() => decimalPipe((this.highCellVoltage() - this.lowCellVoltage()).toFixed(3), 3));
  /** The graph reads its arrays on its own timer, so they take every value, pushed in place. */
  private readonly graphPoints: TopicBinding[] = [
    {
      topic: topics.lowVoltsValue(),
      onValue: (value) => this.lowVoltsData.push({ x: +value.time, y: decimalPipe(value.values[0], 3) })
    },
    {
      topic: topics.highVoltsValue(),
      onValue: (value) => this.highVoltsData.push({ x: +value.time, y: decimalPipe(value.values[0], 3) })
    }
  ];
  mobileThreshold = 1070;
  isDesktop = window.innerWidth >= this.mobileThreshold;
  highVoltsData: GraphData[] = [];
  lowVoltsData: GraphData[] = [];
  resetGraphButton = {
    onClick: () => {
      this.highVoltsData = [];
      this.lowVoltsData = [];
    },
    icon: 'restart_alt',
    ariaLabel: 'Reset the cell voltage graph'
  };

  onResize() {
    this.isDesktop = window.innerWidth >= this.mobileThreshold;
  }

  ngOnInit() {
    subscribeToBindings(this.storage, this.destroyRef, this.graphPoints);
  }
}
