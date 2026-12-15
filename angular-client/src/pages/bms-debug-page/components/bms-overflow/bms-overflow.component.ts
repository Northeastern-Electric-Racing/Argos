import { Component, computed, inject, ChangeDetectionStrategy } from '@angular/core';
import Storage from 'src/services/storage.service';
import { topics } from 'src/utils/topic.utils';
import { InfoBackgroundComponent } from '../../../../components/info-background/info-background.component';
import { ConnectionDotWithMessageComponent } from '../../../../components/connection-dot-with-message/connection-dot-with-message.component';
import TypographyComponent from 'src/components/typography/typography.component';
import VStackComponent from 'src/components/vstack/vstack.component';

@Component({
  selector: 'bms-overflow',
  templateUrl: './bms-overflow.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [InfoBackgroundComponent, ConnectionDotWithMessageComponent, TypographyComponent, VStackComponent]
})
export class BmsOverflowComponent {
  storage = inject(Storage);
  private readonly latest = this.storage.watch(() => topics.perCellOverflowId());
  /** The cell of the last overflow, while it is under 4 s old when it arrives. */
  private readonly overflowID = computed(() => {
    const value = this.latest();
    return value !== undefined && parseFloat(value.time) > Date.now() - 4000 ? parseInt(value.values[0]) : undefined;
  });

  getStatusColor = (): string => {
    const dotColor = this.overflowID() === undefined ? '#19ff30' : 'red';
    return dotColor;
  };

  getStatusMessage = (): string => {
    return this.overflowID() === undefined ? 'Clear' : 'Warning!';
  };
}
