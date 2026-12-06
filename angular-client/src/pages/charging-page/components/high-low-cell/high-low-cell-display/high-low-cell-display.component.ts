import { Component, OnInit, inject, DestroyRef, ChangeDetectionStrategy } from '@angular/core';
import Storage from 'src/services/storage.service';
import { graphTopicsOf, subscribeToBindings, TopicBinding } from 'src/utils/topic-bindings';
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
  /** Every topic the card shows, listed once: its subscriptions and its graph link both come from this list. */
  private readonly bindings: TopicBinding[] = [
    {
      topic: topics.lowVoltsValue(),
      onValue: (value) => {
        this.lowCellVoltage = decimalPipe(value.values[0], 3);
        this.delta = decimalPipe((this.highCellVoltage - this.lowCellVoltage).toFixed(3), 3);
        this.lowVoltsData.push({ x: +value.time, y: this.lowCellVoltage });
      }
    },
    {
      topic: topics.highVoltsValue(),
      onValue: (value) => {
        this.highCellVoltage = decimalPipe(value.values[0], 3);
        this.delta = decimalPipe((this.highCellVoltage - this.lowCellVoltage).toFixed(3), 3);
        this.highVoltsData.push({ x: +value.time, y: this.highCellVoltage });
      }
    }
  ];
  readonly graphTopics = graphTopicsOf(this.bindings);
  delta: number = 0;
  lowCellVoltage: number = 0;
  highCellVoltage: number = 0;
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
    subscribeToBindings(this.storage, this.destroyRef, this.bindings);
  }
}
