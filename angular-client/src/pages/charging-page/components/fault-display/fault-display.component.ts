import { Component, inject, ChangeDetectionStrategy, computed } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { DatePipe } from '@angular/common';
import { FaultService } from 'src/services/fault.service';
import { FaultData } from 'src/utils/types.utils';
import { faultRowClasses } from '../../charging.classes';
import { HiddenFaultsService } from './hidden-faults.service';
import { InfoBackgroundComponent } from '../../../../components/info-background/info-background.component';
import TypographyComponent from 'src/components/typography/typography.component';
import VStackComponent from 'src/components/vstack/vstack.component';

/** The CAN nodes whose Faults the charging page shows, with the label each row gives its node. */
const chargingNodes: Record<string, string> = { Bms: 'BMS', Charger: 'Charger' };

/** One Fault: a recurrence after it expired is a new Fault with its own first-seen time. */
const faultKey = (fault: FaultData) => `${fault.node}/${fault.name}/${fault.occurredAt.getTime()}`;

/**
 * A Fault's name in words: the last part of its topic, without the BMS's severity ("Critical/"),
 * split at underscores and camel case, each word capitalised ("Critical/Pack_too_hot" → "Pack Too Hot",
 * "CommTimeout" → "Comm Timeout", "CCL_Enforce" → "CCL Enforce").
 */
export const faultDisplayName = (name: string): string =>
  (name.split('/').pop() ?? name)
    .replace(/_/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(' ');

@Component({
  selector: 'fault-display',
  templateUrl: './fault-display.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InfoBackgroundComponent, TypographyComponent, VStackComponent, DatePipe]
})
export default class FaultDisplayComponent {
  private feed = toSignal(inject(FaultService).getFaults(), { initialValue: [] });

  /**
   * The expired Faults the reset button hid. The feed resends its whole list every second, so the display
   * keeps filtering them out; an active Fault is never hidden, and shows dimmed once it expires.
   */
  private hidden = inject(HiddenFaultsService).keys;

  /** The feed's BMS and charger Faults, newest first, without the hidden ones. */
  readonly faults = computed(() =>
    this.feed()
      .filter((fault) => Object.hasOwn(chargingNodes, fault.node) && !this.hidden().has(faultKey(fault)))
      .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || a.name.localeCompare(b.name))
      .map((fault) => ({
        key: faultKey(fault),
        type: chargingNodes[fault.node],
        name: faultDisplayName(fault.name),
        occurredAt: fault.occurredAt,
        active: !fault.expired
      }))
  );

  resetButton = {
    onClick: () => this.hideExpired(),
    icon: 'restart_alt',
    ariaLabel: 'Hide the expired faults'
  };

  protected readonly rowClasses = faultRowClasses;

  /** Hides the Faults expired now; keys for Faults the feed has since dropped are let go. */
  private hideExpired() {
    const shown = this.feed();
    const stillListed = new Set(shown.map(faultKey));
    this.hidden.update(
      (hidden) =>
        new Set([
          ...[...hidden].filter((key) => stillListed.has(key)),
          ...shown.filter((fault) => fault.expired).map(faultKey)
        ])
    );
  }
}
