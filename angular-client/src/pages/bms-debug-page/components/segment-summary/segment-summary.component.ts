import { Component, computed, inject, input, ChangeDetectionStrategy } from '@angular/core';
import { Router } from '@angular/router';
import { appRoutes } from 'src/app/app-routes';
import Storage from 'src/services/storage.service';
import { graphTopicsOf, liveTopic } from 'src/utils/topic-bindings';
import { SegmentInfo, Segment, segmentInfo } from 'src/utils/bms.utils';
import { InfoBackgroundComponent } from '../../../../components/info-background/info-background.component';

import { InfoValueDisplayComponent } from '../../../../components/info-value-dispaly/info-value-display.component';
import { DividerComponent } from '../../../../components/divider/divider';
import { ToastButtonComponent } from '../../../../components/toast-button/toast-button.component';
import VStackComponent from 'src/components/vstack/vstack.component';

@Component({
  selector: 'segment-summary',
  templateUrl: './segment-summary.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [InfoBackgroundComponent, InfoValueDisplayComponent, DividerComponent, ToastButtonComponent, VStackComponent]
})
export class SegmentSummaryComponent {
  private router = inject(Router);
  private storage = inject(Storage);
  segmentNumber = input.required<Segment>();
  private readonly keys = computed(() => segmentInfo(this.segmentNumber()));
  /** Every topic the card shows, listed once: what it shows and its graph link both come from this list. */
  private readonly live = {
    temperature: liveTopic(this.storage, () => this.keys().segmentTempKey),
    alphaChipTemp: liveTopic(this.storage, () => this.keys().alphaChipTempKey),
    betaChipTemp: liveTopic(this.storage, () => this.keys().betaChipTempKey),
    voltage: liveTopic(this.storage, () => this.keys().voltageKey)
  };
  graphTopics = computed(() => graphTopicsOf(Object.values(this.live)));
  readonly temperature = this.live.temperature.value;
  readonly alphaChipTemp = this.live.alphaChipTemp.value;
  readonly betaChipTemp = this.live.betaChipTemp.value;
  readonly voltage = this.live.voltage.value;

  /**
   * Opens the segment page for the current segment.
   */
  openSegmentPage = () => {
    this.router.navigate([appRoutes.bmsSegmentViewRoute(this.segmentNumber())]);
  };

  getRelevantKeys = (): SegmentInfo => {
    return segmentInfo(this.segmentNumber());
  };
}
