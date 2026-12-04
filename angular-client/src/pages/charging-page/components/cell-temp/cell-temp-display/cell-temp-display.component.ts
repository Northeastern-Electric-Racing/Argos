import { Component, OnInit, inject, DestroyRef, ChangeDetectionStrategy } from '@angular/core';
import Storage from 'src/services/storage.service';
import { graphTopicsOf, subscribeToBindings, TopicBinding } from 'src/utils/topic-bindings';
import { floatPipe } from 'src/utils/pipes.utils';
import { GraphData } from 'src/utils/types.utils';
import { topics } from 'src/utils/topic.utils';
import { InfoBackgroundComponent } from '../../../../../components/info-background/info-background.component';

import { DividerComponent } from '../../../../../components/divider/divider';
import CellTempMobileComponent from './cell-temp-mobile/cell-temp-mobile.component';
import CellTempGraphComponent from '../cell-temp-graph/cell-temp-graph.component';
import TypographyComponent from 'src/components/typography/typography.component';
import VStackComponent from 'src/components/vstack/vstack.component';
import HStackComponent from 'src/components/hstack/hstack.component';

@Component({
  selector: 'cell-temp-display',
  templateUrl: './cell-temp-display.component.html',
  imports: [
    InfoBackgroundComponent,
    DividerComponent,
    CellTempMobileComponent,
    CellTempGraphComponent,
    TypographyComponent,
    VStackComponent,
    HStackComponent
  ],
  changeDetection: ChangeDetectionStrategy.Eager,
  host: {
    '(window:resize)': 'onResize()'
  }
})
export default class CellTempDisplayComponent implements OnInit {
  private destroyRef = inject(DestroyRef);
  private storage = inject(Storage);
  /** Every topic the card shows, listed once: its subscriptions and its graph link both come from this list. */
  private readonly bindings: TopicBinding[] = [
    {
      topic: topics.highTempValue(),
      onValue: (value) => {
        this.maxTemp = floatPipe(value.values[0]);
        this.cellTempData.push({ x: +value.time, y: this.maxTemp });
      }
    },
    {
      topic: topics.tempAvgValue(),
      onValue: (value) => {
        this.avgTemp = floatPipe(value.values[0]);
      }
    }
  ];
  readonly graphTopics = graphTopicsOf(this.bindings);
  avgTemp: number = 0;
  maxTemp: number = 0;
  resetGraphButton = {
    onClick: () => {
      this.cellTempData = [];
    },
    icon: 'restart_alt',
    ariaLabel: 'Reset the cell temperature graph'
  };
  cellTempData: GraphData[] = [];
  mobileThreshold = 1070;
  isDesktop = window.innerWidth >= this.mobileThreshold;

  onResize() {
    this.isDesktop = window.innerWidth >= this.mobileThreshold;
  }

  ngOnInit() {
    subscribeToBindings(this.storage, this.destroyRef, this.bindings);
  }
}
