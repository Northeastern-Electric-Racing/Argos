import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import Storage from 'src/services/storage.service';
import {
  allSegments,
  getCellChipLabel,
  getChipFromTopicValue,
  getConnectionDotStatusColor,
  segmentInfo
} from 'src/utils/bms.utils';
import { topics } from 'src/utils/topic.utils';
import { BatteryLevelIndicatorComponent } from '../../../../components/battery-level-indicator/battery-level-indicator.component';
import { GlanceThermometerComponent } from '../../../../components/glance-thermometer/glance-thermometer.component';
import { InfoPanelComponent } from '../../../../components/info-panel/info-panel.component';
import { StatDisplayListComponent } from '../../../../components/stat-display-list/stat-display-list.component';
import { StatDisplayComponent } from '../../../../components/stat-display/stat-display.component';

@Component({
  selector: 'bms-at-a-glance',
  templateUrl: './bms-at-a-glance.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    InfoPanelComponent,
    StatDisplayListComponent,
    StatDisplayComponent,
    GlanceThermometerComponent,
    BatteryLevelIndicatorComponent
  ],
  host: {
    class: 'block',
    '(window:resize)': 'onResize()'
  }
})
export class BmsAtAGlanceComponent {
  private storage = inject(Storage);

  private chip = (raw: string) => getChipFromTopicValue(parseInt(raw));

  private segmentVoltages = allSegments.map((seg) => this.storage.watch(() => segmentInfo(seg).totalVoltageKey, parseFloat));
  /** The sum of every segment's voltage, once each has sent one. */
  protected packVoltage = computed(() => {
    const voltages = this.segmentVoltages.map((voltage) => voltage());
    return voltages.every((voltage) => voltage !== undefined) ? voltages.reduce((sum, v) => sum + v, 0) : undefined;
  });
  protected packTemp = this.storage.watch(() => topics.packTemp(), parseInt);
  // SoC is published as a 0–1 fraction, the battery indicator wants a 0–100 percent.
  protected chargeState = this.storage.watch(() => topics.stateOfCharge(), parseFloat);
  protected chargeStatePercent = computed(() => (this.chargeState() ?? 0) * 100);
  protected ccl = this.storage.watch(() => topics.accCCL(), parseInt);
  protected dcl = this.storage.watch(() => topics.accDCL(), parseInt);

  protected highVoltsValue = this.storage.watch(() => topics.highVoltsValue(), parseFloat);
  private highVoltsChip = this.storage.watch(() => topics.highVoltsChip(), this.chip);
  private highVoltsCell = this.storage.watch(() => topics.highVoltsCell(), parseInt);
  protected highVoltsLabel = computed(() => getCellChipLabel(this.highVoltsCell(), this.highVoltsChip()));

  protected lowVoltsValue = this.storage.watch(() => topics.lowVoltsValue(), parseFloat);
  private lowVoltsChip = this.storage.watch(() => topics.lowVoltsChip(), this.chip);
  private lowVoltsCell = this.storage.watch(() => topics.lowVoltsCell(), parseInt);
  protected lowVoltsLabel = computed(() => getCellChipLabel(this.lowVoltsCell(), this.lowVoltsChip()));

  protected highTempValue = this.storage.watch(() => topics.highTempValue(), parseFloat);
  private highTempChip = this.storage.watch(() => topics.highTempChip(), this.chip);
  private highTempCell = this.storage.watch(() => topics.highTempCell(), parseInt);
  protected highTempLabel = computed(() => getCellChipLabel(this.highTempCell(), this.highTempChip()));

  protected enableWidgets = signal(window.innerWidth >= 1000);
  protected getPackVoltageStatusColor = () => getConnectionDotStatusColor(this.packVoltage() ?? 0);

  onResize() {
    this.enableWidgets.set(window.innerWidth >= 1000);
  }
}
