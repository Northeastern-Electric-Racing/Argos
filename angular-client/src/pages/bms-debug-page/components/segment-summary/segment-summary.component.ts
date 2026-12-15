import { Component, computed, inject, input, ChangeDetectionStrategy } from '@angular/core';
import { Router } from '@angular/router';
import { appRoutes } from 'src/app/app-routes';
import Storage from 'src/services/storage.service';
import { graphTopicsOf } from 'src/utils/topic-bindings';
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
    temperature: this.storage.watch(() => this.keys().segmentTempKey, parseFloat),
    alphaChipTemp: this.storage.watch(() => this.keys().alphaChipTempKey, parseFloat),
    betaChipTemp: this.storage.watch(() => this.keys().betaChipTempKey, parseFloat),
    voltage: this.storage.watch(() => this.keys().voltageKey, parseFloat)
  };
  graphTopics = computed(() => graphTopicsOf(Object.values(this.live)));
  readonly temperature = this.live.temperature;
  readonly alphaChipTemp = this.live.alphaChipTemp;
  readonly betaChipTemp = this.live.betaChipTemp;
  readonly voltage = this.live.voltage;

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
