import { Component, computed, inject, signal, viewChild, ChangeDetectionStrategy } from '@angular/core';
import Storage from 'src/services/storage.service';
import { EFUSE_TOPICS } from '../../efuses-page.topics';
import { sendConfig } from 'src/api/car-command.api';
import { InfoBackgroundComponent } from 'src/components/info-background/info-background.component';
import SevenSegmentDisplayComponent from '../seven-segment-display/seven-segment-display.component';
import { LockButtonComponent } from '../lock-button/lock-button.component';
import IndicatorLightComponent from '../indicator-light/indicator-light.component';
import { graphTopicsOf, liveTopic } from 'src/utils/topic-bindings';
import { injectFocusAfterRender } from 'src/ui/focus/focus-after-render';
import { cx, tw } from 'src/ui/recipes/tw';
import { legendClass, panelButtonClass, panelGroupClass } from '../../efuses.classes';

/** A one-shot command: sinks while held (:active), 13px legend (#909's control font), 2 × 2 on phones. */
const commandClass = cx(
  panelButtonClass,
  legendClass,
  tw('min-w-37.5 px-5.5 py-3.5 text-ctrl-sm active:translate-y-[3px] max-md:min-w-0 max-md:px-3')
);

/** The four RTDS commands, each in its own colour on a tint (AA on the tint). */
const COMMANDS = [
  { value: 0, label: 'Sound RTDS', class: cx(commandClass, tw('bg-info/10 text-info')) },
  { value: 1, label: 'Cancel RTDS', class: cx(commandClass, tw('bg-accent/15 text-accent-fg')) },
  { value: 2, label: 'Start Reverse', class: cx(commandClass, tw('bg-success/10 text-success')) },
  { value: 3, label: 'Stop Reverse', class: cx(commandClass, tw('bg-danger/10 text-danger')) }
] as const;

/** A state's number, or nothing for a value that isn't one. */
const numberOrNothing = (raw: string): number | undefined => {
  const value = Number(raw);
  return Number.isNaN(value) ? undefined : value;
};

/**
 * RTDS Debug: four one-shot commands behind a lock. A command sends only while unlocked, then the card locks
 * again and focus moves to the lock.
 */
@Component({
  selector: 'rtds-debug-card',
  templateUrl: './rtds-debug-card.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  host: { class: 'block' },
  imports: [InfoBackgroundComponent, SevenSegmentDisplayComponent, LockButtonComponent, IndicatorLightComponent]
})
export default class RtdsDebugCardComponent {
  private storage = inject(Storage);
  private focusAfterRender = injectFocusAfterRender();
  private lockButton = viewChild.required(LockButtonComponent);

  protected readonly groupClass = cx(panelGroupClass, tw('max-md:grid max-md:grid-cols-2'));
  protected readonly commands = COMMANDS;
  readonly rtdsTopics = EFUSE_TOPICS.VCU.RTDS;
  readonly echo = EFUSE_TOPICS.VCU.Echo;
  /** Every topic the card shows, listed once: what it shows and its graph link both come from this list. */
  private readonly live = {
    pinState: liveTopic(this.storage, () => this.rtdsTopics.Pin_State, numberOrNothing),
    soundingState: liveTopic(this.storage, () => this.rtdsTopics.Sounding_State, numberOrNothing),
    reverseState: liveTopic(this.storage, () => this.rtdsTopics.Reverse_State, numberOrNothing),
    errorState: liveTopic(this.storage, () => this.rtdsTopics.Error_State, numberOrNothing),
    shutdown: liveTopic(this.storage, () => this.echo.BMS_Shutdown, numberOrNothing)
  };
  readonly graphTopics = graphTopicsOf(Object.values(this.live));

  protected readonly displays = [
    { label: 'Pin State', value: computed(() => this.live.pinState.value() ?? 0) },
    { label: 'Sounding State', value: computed(() => this.live.soundingState.value() ?? 0) },
    { label: 'Reverse State', value: computed(() => this.live.reverseState.value() ?? 0) },
    { label: 'Error State', value: computed(() => this.live.errorState.value() ?? 0) }
  ];
  readonly shutdown = computed(() => (this.live.shutdown.value() ?? 0) !== 0);

  isLocked = signal<boolean>(true);

  onLockButtonClick(): void {
    if (this.isLocked()) {
      this.isLocked.set(false);
      return;
    }

    this.lockControls();
  }

  sendRtdsCommand(value: number): void {
    if (this.isLocked()) return;
    sendConfig('RTDSCommand', [value]).catch((error) => {
      console.error('Failed to send RTDS command', error);
    });
    this.lockControls();
    // The pressed command is disabled under the lock: focus goes to the lock, never to <body>.
    this.focusAfterRender(() => this.lockButton().button().nativeElement);
  }

  formatState(value: number): string {
    if (!Number.isFinite(value)) return '0';
    return Math.round(value).toString().padStart(1, '0');
  }

  private lockControls(): void {
    this.isLocked.set(true);
  }
}
