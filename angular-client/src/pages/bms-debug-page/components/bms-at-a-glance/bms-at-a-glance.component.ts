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
import { liveTopic } from 'src/utils/topic-bindings';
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

  /** A topic's latest value, parsed; undefined until one arrives. */
  private live = <T = number>(topic: string, parse?: (raw: string) => T) =>
    liveTopic(this.storage, () => topic, parse).value;
  private int = (raw: string) => parseInt(raw);
  private chip = (raw: string) => getChipFromTopicValue(parseInt(raw));

  private segmentVoltages = allSegments.map((seg) => this.live(segmentInfo(seg).totalVoltageKey));
  /** The sum of every segment's voltage, once each has sent one. */
  protected packVoltage = computed(() => {
    const voltages = this.segmentVoltages.map((voltage) => voltage());
    return voltages.every((voltage) => voltage !== undefined) ? voltages.reduce((sum, v) => sum + v, 0) : undefined;
  });
  protected packTemp = this.live(topics.packTemp(), this.int);
  // SoC is published as a 0–1 fraction, the battery indicator wants a 0–100 percent.
  protected chargeState = this.live(topics.stateOfCharge());
  protected chargeStatePercent = computed(() => (this.chargeState() ?? 0) * 100);
  protected ccl = this.live(topics.accCCL(), this.int);
  protected dcl = this.live(topics.accDCL(), this.int);

  protected highVoltsValue = this.live(topics.highVoltsValue());
  private highVoltsChip = this.live(topics.highVoltsChip(), this.chip);
  private highVoltsCell = this.live(topics.highVoltsCell(), this.int);
  protected highVoltsLabel = computed(() => getCellChipLabel(this.highVoltsCell(), this.highVoltsChip()));

  protected lowVoltsValue = this.live(topics.lowVoltsValue());
  private lowVoltsChip = this.live(topics.lowVoltsChip(), this.chip);
  private lowVoltsCell = this.live(topics.lowVoltsCell(), this.int);
  protected lowVoltsLabel = computed(() => getCellChipLabel(this.lowVoltsCell(), this.lowVoltsChip()));

  protected highTempValue = this.live(topics.highTempValue());
  private highTempChip = this.live(topics.highTempChip(), this.chip);
  private highTempCell = this.live(topics.highTempCell(), this.int);
  protected highTempLabel = computed(() => getCellChipLabel(this.highTempCell(), this.highTempChip()));

  protected enableWidgets = signal(window.innerWidth >= 1000);
  protected getPackVoltageStatusColor = () => getConnectionDotStatusColor(this.packVoltage() ?? 0);

  onResize() {
    this.enableWidgets.set(window.innerWidth >= 1000);
  }
}
