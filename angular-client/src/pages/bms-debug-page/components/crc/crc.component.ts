import { Component, computed, inject, ChangeDetectionStrategy } from '@angular/core';
import Storage from 'src/services/storage.service';
import { topics } from 'src/utils/topic.utils';
import { InfoBackgroundComponent } from '../../../../components/info-background/info-background.component';
import { ConnectionDotWithMessageComponent } from '../../../../components/connection-dot-with-message/connection-dot-with-message.component';
import TypographyComponent from 'src/components/typography/typography.component';
import VStackComponent from 'src/components/vstack/vstack.component';

@Component({
  selector: 'crc',
  templateUrl: './crc.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  imports: [InfoBackgroundComponent, ConnectionDotWithMessageComponent, TypographyComponent, VStackComponent]
})
export class CRCComponent {
  storage = inject(Storage);
  private readonly latest = this.storage.watch(() => topics.pecErrorChip());
  /** The chip of the last error, while it is under 4 s old when it arrives. */
  private readonly pecErrorChip = computed(() => {
    const value = this.latest();
    return value !== undefined && parseFloat(value.time) > Date.now() - 4000 ? parseInt(value.values[0]) : undefined;
  });

  getStatusColor = (): string => {
    const dotColor = this.pecErrorChip() === undefined ? '#19ff30' : 'red';
    return dotColor;
  };

  getStatusMessage = (): string => {
    return this.pecErrorChip() === undefined ? 'Clear' : 'Warning!';
  };
}
