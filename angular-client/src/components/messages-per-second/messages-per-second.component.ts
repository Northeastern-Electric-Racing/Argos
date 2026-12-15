import { Component, computed, inject, input, ChangeDetectionStrategy } from '@angular/core';
import Storage from 'src/services/storage.service';
import { topics } from 'src/utils/topic.utils';
import { liveTopic } from 'src/utils/topic-bindings';
import TypographyComponent from '../typography/typography.component';
import VStackComponent from '../vstack/vstack.component';

@Component({
  selector: 'messages-per-second',
  templateUrl: './messages-per-second.component.html',
  imports: [TypographyComponent, VStackComponent],
  changeDetection: ChangeDetectionStrategy.Eager
})
export class MessagesPerSecondComponent {
  small = input<boolean>(false);
  private storageService = inject(Storage);
  private readonly messagesPerSecond = liveTopic(
    this.storageService,
    () => topics.msgsPerSecond(),
    (raw) => parseInt(raw)
  ).value;

  /** Small, muted text: the rate is chrome next to the clock, not a reading. */
  textClass = computed(() => (this.small() ? 'text-xs text-fg-muted' : 'text-sm text-fg-muted'));

  getDisplayNumber = () => {
    return this.messagesPerSecond()?.toString() ?? 'N/A';
  };
  getDisplaySubheader = () => {
    return ' Msgs/Sec';
  };
}
