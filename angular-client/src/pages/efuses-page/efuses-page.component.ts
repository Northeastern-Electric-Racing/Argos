import { Component, computed, inject, ChangeDetectionStrategy } from '@angular/core';
import { liveTopic } from 'src/utils/topic-bindings';
import { EFUSE_TOPICS } from './efuses-page.topics';

import EfuseCardComponent, { EfuseLockMode } from './components/efuse-card/efuse-card.component';
import RtdsDebugCardComponent from './components/rtds-debug-card/rtds-debug-card.component';
import GridLayoutComponent from 'src/components/grid-layout/grid-layout.component';
import Storage from 'src/services/storage.service';
import StatusBarComponent from 'src/components/status-bar/status-bar.component';
import LvBatteryChipComponent from './components/lv-battery-chip/lv-battery-chip.component';
import { tw } from 'src/ui/recipes/tw';

/**
 * Each zone's heading and the note under it. A heading after the first sits 20px under the grid above it; the
 * first is the column's first child, so it stays flush with the page's padding.
 */
const zone = {
  heading: tw('m-0 text-2xl font-black not-first:pt-5'),
  note: tw('m-0 pb-2.5')
} as const;

/**
 * Container for the eFuses page, displays eFuse status and controls.
 */
@Component({
  selector: 'efuses-page',
  templateUrl: './efuses-page.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  // A block host, so the sticky status bar's containing block spans the whole page, not one viewport.
  host: { class: 'block' },
  imports: [GridLayoutComponent, EfuseCardComponent, RtdsDebugCardComponent, StatusBarComponent, LvBatteryChipComponent]
})
export default class EfusesPageComponent {
  private storage = inject(Storage);

  protected readonly zone = zone;
  readonly EfuseLockMode = EfuseLockMode;
  readonly topics = EFUSE_TOPICS;

  // LV Battery chip data for the status bar. Warning is driven purely by the firmware
  // low-voltage fault flag (never a hardcoded voltage cutoff); this is the physical LV
  // battery (VCU/LV/voltage), distinct from the LV eFuse card (VCU/eFuses/LV/Voltage).
  readonly voltage = liveTopic(this.storage, () => EFUSE_TOPICS.VCU.LV.Voltage).value;
  private readonly lowVoltageFault = liveTopic(
    this.storage,
    () => EFUSE_TOPICS.VCU.LV.LowVoltageFault,
    (raw) => Number(raw) === 1
  ).value;
  readonly faulted = computed(() => this.lowVoltageFault() ?? false);
}
