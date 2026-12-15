import { Component, OnInit, computed, inject, DestroyRef, ChangeDetectionStrategy } from '@angular/core';
import Storage from 'src/services/storage.service';
import { graphTopicsOf, liveTopic, subscribeToBindings, TopicBinding } from 'src/utils/topic-bindings';
import { topics } from 'src/utils/topic.utils';
import { GraphData } from 'src/utils/types.utils';
import { InfoBackgroundComponent } from '../../../../../components/info-background/info-background.component';
import PackVoltageMobileDisplayComponent from './pack-voltage-mobile/pack-voltage-mobile.component';
import PackVoltageGraphComponent from '../pack-voltage-graph/pack-voltage-graph.component';
import TypographyComponent from 'src/components/typography/typography.component';
import HStackComponent from 'src/components/hstack/hstack.component';

@Component({
  selector: 'pack-voltage-display',
  templateUrl: './pack-voltage-display.component.html',
  imports: [
    InfoBackgroundComponent,
    PackVoltageMobileDisplayComponent,
    PackVoltageGraphComponent,
    TypographyComponent,
    HStackComponent
  ],
  changeDetection: ChangeDetectionStrategy.Eager,
  host: {
    '(window:resize)': 'onResize()'
  }
})
export default class PackVoltageDisplayComponent implements OnInit {
  private destroyRef = inject(DestroyRef);
  private storage = inject(Storage);
  private readonly voltageTopic = liveTopic(this.storage, () => topics.packVoltage());
  readonly graphTopics = graphTopicsOf([this.voltageTopic]);
  readonly voltage = computed(() => this.voltageTopic.value() ?? 0);
  /** The graph reads its array on its own timer, so it takes every value, pushed in place. */
  private readonly graphPoints: TopicBinding[] = [
    {
      topic: topics.packVoltage(),
      onValue: (value) => this.packVoltData.push({ x: +value.time, y: parseFloat(value.values[0]) })
    }
  ];
  packVoltData: GraphData[] = [];
  resetGraphButton = {
    onClick: () => {
      this.packVoltData = [];
    },
    icon: 'restart_alt',
    ariaLabel: 'Reset the pack voltage graph'
  };
  mobileThreshold = 1070;
  isDesktop = window.innerWidth >= this.mobileThreshold;

  onResize() {
    this.isDesktop = window.innerWidth >= this.mobileThreshold;
  }

  ngOnInit() {
    subscribeToBindings(this.storage, this.destroyRef, this.graphPoints);
  }
}
