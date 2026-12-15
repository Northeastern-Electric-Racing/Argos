import { Component, computed, inject, input, DestroyRef, ChangeDetectionStrategy, OnInit, signal } from '@angular/core';
import { ConnectionDotConfig, ThermometerConfig } from 'src/components/info-value-dispaly/info-value-display.component';
import Storage from 'src/services/storage.service';
import { graphTopicsOf, liveTopic, subscribeToBindings, TopicBinding } from 'src/utils/topic-bindings';
import { Chip, getCellVoltageStatusColor, Segment } from 'src/utils/bms.utils';
import { topics } from 'src/utils/topic.utils';
import { InfoBackgroundComponent } from '../../../../components/info-background/info-background.component';

import { InfoValueDisplayComponent } from '../../../../components/info-value-dispaly/info-value-display.component';
import { ConnectionDotWithMessageComponent } from '../../../../components/connection-dot-with-message/connection-dot-with-message.component';
import TypographyComponent from 'src/components/typography/typography.component';
import VStackComponent from 'src/components/vstack/vstack.component';
import HStackComponent from 'src/components/hstack/hstack.component';

@Component({
  selector: 'segment-at-a-glance',
  templateUrl: './segment-at-a-glance.component.html',
  imports: [
    InfoBackgroundComponent,
    InfoValueDisplayComponent,
    ConnectionDotWithMessageComponent,
    TypographyComponent,
    VStackComponent,
    HStackComponent
  ],
  changeDetection: ChangeDetectionStrategy.Eager,
  host: {
    '(window:resize)': 'onResize()'
  }
})
export class SegmentAtAGlanceComponent implements OnInit {
  private destroyRef = inject(DestroyRef);
  private storage = inject(Storage);
  segmentNumber = input.required<Segment>();
  /** Every topic the card shows, listed once: what it shows and its graph link both come from this list. */
  private readonly live = {
    voltage: liveTopic(this.storage, () => topics.segmentVoltage(this.segmentNumber())),
    temperature: liveTopic(this.storage, () => topics.segmentTemp(this.segmentNumber())),
    alphaChipTemp: liveTopic(this.storage, () => topics.dieTemp(this.segmentNumber(), Chip.Alpha)),
    betaChipTemp: liveTopic(this.storage, () => topics.dieTemp(this.segmentNumber(), Chip.Beta))
  };
  /** A PEC error names one failing chip: even for alpha, odd for beta. Each light keeps the last of its kind. */
  private readonly crc: TopicBinding = {
    topic: topics.pecErrorChip(),
    // PECErrorChip is no longer stored, so the CRC status can't be graphed
    graphable: false,
    onValue: (value) => {
      const chip = parseInt(value.values[0]);
      if (chip % 2 === 0) {
        this.alphaCrc.set(chip);
      } else {
        this.betaCrc.set(chip);
      }
    }
  };
  graphTopics = computed(() => graphTopicsOf([...Object.values(this.live), this.crc]));
  readonly voltage = computed(() => this.live.voltage.value() ?? 0);
  readonly temperature = computed(() => this.live.temperature.value() ?? 0);
  readonly alphaChipTemp = computed(() => this.live.alphaChipTemp.value() ?? 0);
  readonly betaChipTemp = computed(() => this.live.betaChipTemp.value() ?? 0);
  readonly alphaCrc = signal(0);
  readonly betaCrc = signal(0);
  private readonly thermometer = (currentValue: number): ThermometerConfig => ({
    type: 'thermometer-config',
    currentValue,
    min: 0,
    max: 60
  });
  readonly thermometerConfigAlphaChip = computed(() => this.thermometer(this.alphaChipTemp()));
  readonly thermometerConfigBetaChip = computed(() => this.thermometer(this.betaChipTemp()));
  readonly thermometerConfigSegment = computed(() => this.thermometer(this.temperature()));

  enableWidgets = window.innerWidth >= 1000;
  onResize() {
    this.enableWidgets = window.innerWidth >= 1000;
  }

  ngOnInit(): void {
    subscribeToBindings(this.storage, this.destroyRef, [this.crc]);
  }

  getAlphaCrcColor = (): string => {
    return this.alphaCrc() === 0 ? 'green' : 'red';
  };

  getBetaCrcColor = (): string => {
    return this.betaCrc() === 0 ? 'green' : 'red';
  };
  getStatusColor = (): string => {
    return getCellVoltageStatusColor(this.voltage());
  };
  connectionDotConfig: ConnectionDotConfig = {
    type: 'connection-dot-config',
    getStatusColor: this.getStatusColor
  };
}
