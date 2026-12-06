import { Component, computed, inject, input, OnInit, DestroyRef, ChangeDetectionStrategy } from '@angular/core';
import { Router } from '@angular/router';
import { appRoutes } from 'src/app/app-routes';
import Storage from 'src/services/storage.service';
import { graphTopicsOf, subscribeToBindings, TopicBinding } from 'src/utils/topic-bindings';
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
export class SegmentSummaryComponent implements OnInit {
  private destroyRef = inject(DestroyRef);
  private router = inject(Router);
  private storage = inject(Storage);
  segmentNumber = input.required<Segment>();
  /** Every topic the card shows, listed once: its subscriptions and its graph link both come from this list. */
  private bindings = computed<TopicBinding[]>(() => {
    const keys = segmentInfo(this.segmentNumber());
    return [
      { topic: keys.segmentTempKey, onValue: (value) => (this.temperature = parseFloat(value.values[0])) },
      { topic: keys.alphaChipTempKey, onValue: (value) => (this.alphaChipTemp = parseFloat(value.values[0])) },
      { topic: keys.betaChipTempKey, onValue: (value) => (this.betaChipTemp = parseFloat(value.values[0])) },
      { topic: keys.voltageKey, onValue: (value) => (this.voltage = parseFloat(value.values[0])) }
    ];
  });
  graphTopics = computed(() => graphTopicsOf(this.bindings()));
  temperature!: number;
  alphaChipTemp!: number;
  betaChipTemp!: number;
  voltage!: number;

  ngOnInit(): void {
    subscribeToBindings(this.storage, this.destroyRef, this.bindings());
  }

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
