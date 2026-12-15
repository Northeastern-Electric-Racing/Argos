import { Component, input, computed, signal, linkedSignal, viewChild, ChangeDetectionStrategy } from '@angular/core';
import Storage from 'src/services/storage.service';
import { graphTopicsOf } from 'src/utils/topic-bindings';
import { DataValue } from 'src/utils/socket.utils';
import { decimalPipe } from 'src/utils/pipes.utils';
import { sendConfig } from 'src/api/car-command.api';
import { EFUSE_TOPICS } from '../../efuses-page.topics';
import { InfoBackgroundComponent } from '../../../../components/info-background/info-background.component';
import SevenSegmentDisplayComponent from '../seven-segment-display/seven-segment-display.component';
import IndicatorLightComponent from '../indicator-light/indicator-light.component';
import EfuseSwitchComponent, { EfuseSwitchState } from '../efuse-switch/efuse-switch.component';
import { LockButtonComponent } from '../lock-button/lock-button.component';
import { inject } from '@angular/core';
import { injectFocusAfterRender } from 'src/ui/focus/focus-after-render';
import { tw } from 'src/ui/recipes/tw';

export enum EfuseLockMode {
  Unlocked,
  UnlockToEdit,
  ReadOnly
}

/**
 * Component to display individual eFuse status.
 *
 * Supports two card types:
 *  - Type 1 (ON / OFF only): leave the auto-mode inputs empty.
 *  - Type 2 (ON / OFF / AUTO): provide `autoDataType`, `autoLabel`,
 *    and `autoUnit` to enable the AUTO option and show a small
 *    seven-segment display for the telemetry value that controls the
 *    eFuse's state in AUTO mode.
 *
 * A caution card (UnlockToEdit) gates its switch behind the lock: a command sends only while unlocked, then the
 * card locks again and focus moves to the lock (the pressed switch button is disabled under it). The switch shows
 * a new position at once and goes back to the previous one when the command fails.
 */
@Component({
  selector: 'efuse-card',
  templateUrl: './efuse-card.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  host: { class: 'block h-full w-full' },
  imports: [
    InfoBackgroundComponent,
    SevenSegmentDisplayComponent,
    IndicatorLightComponent,
    EfuseSwitchComponent,
    LockButtonComponent
  ]
})
export default class EfuseCardComponent {
  private storage = inject(Storage);
  private focusAfterRender = injectFocusAfterRender();
  private lockButton = viewChild(LockButtonComponent);

  /** The small labels under the ADC and AUTO displays */
  protected readonly displayLabelClass = tw('text-sm leading-[1.2] font-black text-fg');

  /** The switch row: the AUTO display at the far end when there is one; centred and wrapping on phones */
  protected controlRowClass = computed(() =>
    this.hasAutoMode()
      ? tw('flex w-full flex-wrap items-center justify-between gap-5 max-md:justify-center')
      : tw('flex w-full flex-wrap items-center justify-center gap-5')
  );

  private static readonly FIGURE_SPACE = '\u2007';

  private static readonly EFUSE_KEY_FALLBACK: keyof typeof EFUSE_TOPICS.VCU.eFuses = 'Dashboard';

  // ── Common inputs (required for every eFuse card) ──
  efuseName = input.required<string>();
  efuseTopicKey = input.required<keyof typeof EFUSE_TOPICS.VCU.eFuses>();
  stateDataType = input<string | undefined>(undefined);
  controlStateDataType = input<string | undefined>(undefined);
  commandKey = input<string | null>(null);
  adcDataType = input<string | undefined>(undefined);
  voltageDataType = input<string | undefined>(undefined);
  currentDataType = input<string | undefined>(undefined);
  faultedDataType = input<string | undefined>(undefined);
  enabledDataType = input<string | undefined>(undefined);
  maxCurrent = input.required<string>();

  // ── Optional AUTO-mode inputs (Type 2 cards only) ──
  // When `autoDataType` is provided the card becomes Type 2:
  //   • The switch gains an AUTO button.
  //   • A small seven-segment display shows the controlling telemetry value.
  autoDataType = input<string | undefined>(undefined);
  autoLabel = input<string>('Auto Value');
  autoUnit = input<string>('°C');
  autoDigits = input<number>(3);
  autoDecimals = input<number>(1);
  notice = input<string>(''); // Component param allowing you to put a note/warning/etc, in the top-right corner of the card.
  lockMode = input<EfuseLockMode>(EfuseLockMode.UnlockToEdit);

  // ── Shared seven-segment display inputs ──
  readonly largeDisplayFontSize: number = 80;
  readonly largeDisplayUnitFontSize: number = 30;

  readonly smallDisplayFontSize: number = 40;
  readonly smallDisplayUnitFontSize: number = 20;
  readonly smallDisplayPaddingTop: number = 10;
  readonly smallDisplayPaddingRight: number = 12;
  readonly smallDisplayPaddingBottom: number = 4;
  readonly smallDisplayPaddingLeft: number = 12;

  readonly controlDisplayFontSize: number = 14;
  readonly controlDisplayPaddingTop: number = 6;
  readonly controlDisplayPaddingRight: number = 10;
  readonly controlDisplayPaddingBottom: number = 4;
  readonly controlDisplayPaddingLeft: number = 10;

  // ── Locking state ──
  isLocked = signal<boolean>(true);

  showsLockButton = computed(() => this.lockMode() === EfuseLockMode.UnlockToEdit);
  private isForceLocked = computed(() => this.lockMode() === EfuseLockMode.ReadOnly);
  private relockAfterCommand = computed(() => this.lockMode() === EfuseLockMode.UnlockToEdit);

  effectivelyLocked = computed(() =>
    this.isForceLocked() ? true : this.lockMode() === EfuseLockMode.Unlocked ? false : this.isLocked()
  );

  /** Whether this card supports AUTO mode (Type 2) */
  hasAutoMode = computed(() => this.autoDataType() !== undefined);

  /** Derived topic bundle for this eFuse key */
  private efuseTopicBundle = computed(() => {
    const key = this.efuseTopicKey() ?? EfuseCardComponent.EFUSE_KEY_FALLBACK;
    return EFUSE_TOPICS.VCU.eFuses[key];
  });

  /** Derived Calypso command topic for this eFuse key */
  private efuseCommandTopic = computed(() => {
    const key = this.efuseTopicKey() ?? EfuseCardComponent.EFUSE_KEY_FALLBACK;
    return EFUSE_TOPICS.Calypso.eFuse_Commands[key];
  });

  private resolvedStateDataType = computed(() => this.stateDataType() ?? this.efuseCommandTopic());
  private resolvedControlStateDataType = computed(
    () => this.controlStateDataType() ?? this.efuseTopicBundle().Control_State
  );
  private resolvedAdcDataType = computed(() => this.adcDataType() ?? this.efuseTopicBundle().ADC);
  private resolvedVoltageDataType = computed(() => this.voltageDataType() ?? this.efuseTopicBundle().Voltage);
  private resolvedCurrentDataType = computed(() => this.currentDataType() ?? this.efuseTopicBundle().Current);
  private resolvedFaultedDataType = computed(() => this.faultedDataType() ?? this.efuseTopicBundle().Faulted);
  private resolvedEnabledDataType = computed(() => this.enabledDataType() ?? this.efuseTopicBundle().Enabled);

  /** The topics the card shows the latest value of. */
  private readonly live = {
    adcRaw: this.storage.watch(
      () => this.resolvedAdcDataType(),
      (raw) => parseInt(raw)
    ),
    voltage: this.storage.watch(
      () => this.resolvedVoltageDataType(),
      (raw) => decimalPipe(raw, 2)
    ),
    current: this.storage.watch(
      () => this.resolvedCurrentDataType(),
      (raw) => decimalPipe(raw, 2)
    ),
    isFaulted: this.storage.watch(
      () => this.resolvedFaultedDataType(),
      (raw) => Number(raw) === 1
    ),
    isEnabled: this.storage.watch(
      () => this.resolvedEnabledDataType(),
      (raw) => Number(raw) === 1
    ),
    // VCU control state (0=ON, 1=AUTO, 2=OFF)
    controlState: this.storage.watch(() => this.resolvedControlStateDataType(), Number),
    // Calypso eFuse state (0=ON, 1=AUTO, 2=OFF), kept whole: each value from the car, even a repeated one, is new
    state: this.storage.watch(() => this.resolvedStateDataType()),
    // The AUTO-mode telemetry value (Type 2 cards only)
    autoValue: this.storage.watch(
      () => this.autoDataType(),
      (raw) => decimalPipe(raw, this.autoDecimals())
    )
  };
  /**
   * The graph link (the title bar's graph icon) opens every topic the card shows, in the order it lists them. The
   * Calypso command echo is shown but not graphable.
   */
  graphTopics = computed(() => {
    const { adcRaw, voltage, current, isFaulted, isEnabled, controlState, state, autoValue } = this.live;
    return graphTopicsOf([
      adcRaw,
      voltage,
      current,
      isFaulted,
      isEnabled,
      controlState,
      { topic: state.topic, graphable: false },
      autoValue
    ]);
  });

  /** The command key to send to Calypso (falls back to efuseName) */
  resolvedCommandKey = computed(() => this.commandKey() ?? this.efuseName());

  /** The switch options passed to <efuse-switch> */
  switchOptions = computed<EfuseSwitchState[]>(() => {
    const includeAuto = this.hasAutoMode() || this.switchState() === 'AUTO';
    return includeAuto ? ['ON', 'OFF', 'AUTO'] : ['ON', 'OFF'];
  });

  // ── Data properties ──
  readonly adcRaw = computed(() => this.live.adcRaw() ?? 0);
  readonly voltage = computed(() => this.live.voltage() ?? 0);
  readonly current = computed(() => this.live.current() ?? 0);
  readonly isFaulted = computed(() => this.live.isFaulted() ?? false);
  readonly isEnabled = computed(() => this.live.isEnabled() ?? false);
  readonly autoValue = computed(() => this.live.autoValue() ?? 0);
  /** Calypso's state, which a click on the switch also sets until the car sends a value, even the same one again. */
  switchState = linkedSignal<DataValue | undefined, EfuseSwitchState>({
    source: this.live.state,
    computation: (value, previous) => {
      const raw = Number(value?.values[0]);
      if (raw === 0) return 'ON';
      if (raw === 1) return 'AUTO';
      if (raw === 2) return 'OFF';
      return previous?.value ?? 'OFF';
    }
  });
  /** The VCU control state; a value that isn't a number leaves the last state shown ('Null' before any). */
  readonly controlStateDisplay = linkedSignal<number | undefined, string>({
    source: this.live.controlState,
    computation: (raw, previous) =>
      raw === undefined || Number.isNaN(raw) ? previous?.value ?? 'Null' : this.formatControlState(raw)
  }).asReadonly();

  /** Handle switch state change — sends the appropriate CAN message; reverts the switch if it fails */
  onSwitchStateChange(state: EfuseSwitchState): void {
    if (this.effectivelyLocked()) return;
    const payload = state === 'ON' ? 0 : state === 'AUTO' ? 1 : 2;
    const previous = this.switchState();
    this.switchState.set(state);
    sendConfig(this.resolvedCommandKey(), [payload])
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
      })
      .catch((error) => {
        console.error(`Failed to send ${this.efuseName()} command`, error);
        // Calypso may have reported a newer state meanwhile; only undo our own optimistic one.
        if (this.switchState() === state) this.switchState.set(previous);
      });
    if (this.relockAfterCommand()) {
      this.lockEfuse();
      this.focusAfterRender(() => this.lockButton()?.button().nativeElement);
    }
  }

  onLockButtonClick(): void {
    if (this.isLocked()) {
      this.isLocked.set(false);
      return;
    }

    this.lockEfuse();
  }

  lockEfuse(): void {
    this.isLocked.set(true);
  }

  private formatControlState(raw: number): string {
    const pad = EfuseCardComponent.FIGURE_SPACE;
    if (raw === 0) return `${pad}On${pad}`;
    if (raw === 1) return 'Auto';
    if (raw === 2) return `${pad}OFF`;
    return 'Null';
  }
}
