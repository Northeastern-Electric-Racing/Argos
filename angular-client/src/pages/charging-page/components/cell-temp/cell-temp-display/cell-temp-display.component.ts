import { Component, OnInit, computed, inject, DestroyRef, ChangeDetectionStrategy } from '@angular/core';
import Storage from 'src/services/storage.service';
import { graphTopicsOf, liveTopic, subscribeToBindings, TopicBinding } from 'src/utils/topic-bindings';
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
  /** Every topic the card shows, listed once: what it shows and its graph link both come from this list. */
  private readonly live = {
    maxTemp: liveTopic(this.storage, () => topics.highTempValue(), floatPipe),
    avgTemp: liveTopic(this.storage, () => topics.tempAvgValue(), floatPipe)
  };
  readonly graphTopics = graphTopicsOf(Object.values(this.live));
  readonly maxTemp = computed(() => this.live.maxTemp.value() ?? 0);
  readonly avgTemp = computed(() => this.live.avgTemp.value() ?? 0);
  /** The graph reads its array on its own timer, so it takes every value, pushed in place. */
  private readonly graphPoints: TopicBinding[] = [
    {
      topic: topics.highTempValue(),
      onValue: (value) => this.cellTempData.push({ x: +value.time, y: floatPipe(value.values[0]) })
    }
  ];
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
    subscribeToBindings(this.storage, this.destroyRef, this.graphPoints);
  }
}
