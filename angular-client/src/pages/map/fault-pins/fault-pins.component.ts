import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  untracked,
  viewChild
} from '@angular/core';
import { Router } from '@angular/router';
import { Map as MapLibreMap, Marker } from 'maplibre-gl';
import { appRoutes } from 'src/app/app-routes';
import { FaultService } from 'src/services/fault.service';
import { UiButtonDirective, UiIconButtonDirective } from 'src/ui/button/button.directive';
import { UiIconComponent } from 'src/ui/icon/icon.component';
import { injectFocusAfterRender } from 'src/ui/focus/focus-after-render';
import { UiPopoverComponent } from 'src/ui/popover/popover.component';
import { iconBaseClass, iconClasses, iconFontClass, iconFontLeadingClass } from 'src/ui/recipes/icon';
import { cx, tw } from 'src/ui/recipes/tw';
import { formatMs } from 'src/utils/lap-timer.types';
import { traceAt } from 'src/utils/map.utils';
import { Coordinate, FaultData } from 'src/utils/types.utils';
import { FAULT_KINDS, faultKind, lapFaults } from '../lap-faults';
import { MapPageService, sameJson } from '../map-page.service';

/** A fault where it began on the run's trace (traceAt's `at`); `key` tells it from a later fault of the same name */
type Pin = { key: string; fault: FaultData; at: Coordinate & { gps: boolean } };

/** Seconds to a tenth: how long a fault was active, and how far into its lap it began */
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

// The pin, in its kind's color: a disc edged in the page's color, so it stands out on any line, over a pointer whose
// tip (the button's bottom middle, the marker's anchor) is where the fault began. The disc takes the focus ring, and a
// ring of its own while the pin's popover is open. z-1 keeps the pins over markers added after them (the timing lines'
// ends), z-2 a ticked lap's over the other laps', and the map's own stacking context keeps them under the page's
// readouts.
const PIN_CLASS = tw(
  'group z-1 flex h-10 w-8 cursor-pointer flex-col items-center border-0 bg-transparent p-0 pt-0.5 outline-none data-ticked:z-2'
);
const DISC_CLASS = tw(
  'grid size-7 place-items-center rounded-full border-2 border-solid border-page bg-current group-focus-visible:focus-ring group-aria-expanded:outline-2 group-aria-expanded:outline-offset-2 group-aria-expanded:outline-fg group-aria-expanded:outline-solid'
);
const POINTER_CLASS = tw('mt-px border-x-6 border-t-9 border-b-0 border-solid border-x-transparent border-t-current');
const GLYPH_CLASS = cx(iconBaseClass, iconClasses.sm, iconFontClass, iconFontLeadingClass, tw('text-on-status'));

/**
 * A fault's pin for MapLibre's marker: a button named as the Faults page names the fault, which opens its popover.
 * Built here, not in the template: MapLibre moves a marker's element into its canvas container, and Angular's @for,
 * which inserts a new pin beside its neighbors, would lose track of them. The glyph is <ui-icon>'s markup, from its
 * recipe.
 */
const pinElement = (fault: FaultData, open: (event: MouseEvent) => void) => {
  const kind = FAULT_KINDS[faultKind(fault)];
  const pin = document.createElement('button');
  pin.type = 'button';
  pin.className = cx(PIN_CLASS, kind.color);
  pin.setAttribute('aria-label', `${kind.severity} fault: ${fault.name}`);
  pin.setAttribute('aria-haspopup', 'dialog');
  pin.setAttribute('aria-expanded', 'false');
  const disc = pin.appendChild(document.createElement('span'));
  disc.className = DISC_CLASS;
  const glyph = disc.appendChild(document.createElement('span'));
  glyph.className = GLYPH_CLASS;
  glyph.translate = false;
  glyph.textContent = kind.glyph;
  pin.appendChild(document.createElement('span')).className = POINTER_CLASS;
  pin.addEventListener('click', (event) => {
    // MapLibre hears a click on a marker as a click on the map, which would place a timing line's end under the pin.
    event.stopPropagation();
    open(event);
  });
  return pin;
};

/**
 * The run's faults, pinned on the map where the car was when each began, while View options' Fault pins is on, and the
 * popover a pin opens: what the fault is and where from, when, and in which lap. The faults are on the car's clock, as
 * the trace is, so a fault's place is the trace at its time.
 *
 * The pins are HTML markers, not a map layer, so each is a button the keyboard can reach and a popover can hang from.
 * One popover serves them all, so only one shows at a time; Escape, a click outside and its × close it.
 */
@Component({
  selector: 'map-fault-pins',
  templateUrl: './fault-pins.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, UiPopoverComponent, UiIconComponent, UiButtonDirective, UiIconButtonDirective]
})
export default class FaultPinsComponent {
  private page = inject(MapPageService);
  private faultService = inject(FaultService);
  private router = inject(Router);
  private focusAfterRender = injectFocusAfterRender();
  /**
   * The faults on the trace, in the order they began; one from before the run has no place on it. Of those that began at
   * the same moment, so at one spot (the BMS sends all of its at once), a critical one comes last, as the last is on top.
   * The trace grows up to 10 times a second, and scylla resends its faults every second: neither changes the pins unless
   * a fault or its place did.
   */
  private pins = computed<Pin[]>(
    () => {
      if (!this.page.faultPins()) return [];
      const trace = this.page.trace();
      return this.page
        .faults()
        .flatMap((fault) => {
          const at = traceAt(trace, fault.occurredAt.getTime());
          return at ? [{ key: `${fault.node}/${fault.name}@${fault.occurredAt.getTime()}`, fault, at }] : [];
        })
        .sort(
          (first, second) =>
            first.fault.occurredAt.getTime() - second.fault.occurredAt.getTime() ||
            Number(faultKind(first.fault) === 'critical') - Number(faultKind(second.fault) === 'critical')
        );
    },
    { equal: sameJson }
  );
  private popover = viewChild.required(UiPopoverComponent);
  private content = viewChild<ElementRef<HTMLElement>>('content');
  /** The open pin's fault as the popover says it, kept up to date as scylla resends it: an active fault's time grows */
  protected details = computed(() => {
    const pin = this.pins().find(({ key }) => key === this.page.openPin());
    if (!pin) return null;
    const { fault, at } = pin;
    const kind = FAULT_KINDS[faultKind(fault)];
    const active = seconds(fault.lastSeen.getTime() - fault.occurredAt.getTime());
    // A fault seen once has no time active to tell.
    const state =
      active === seconds(0)
        ? fault.expired
          ? 'cleared'
          : 'active'
        : `active ${active}${fault.expired ? ', then cleared' : ''}`;
    // Under this one's pin, as they began at the same moment
    const others = this.pins()
      .filter((other) => other !== pin && other.fault.occurredAt.getTime() === fault.occurredAt.getTime())
      .map(({ fault }) => fault.name);
    const source = `${fault.node} · ${kind.severity} · ${state}`;
    return { fault, kind, source, gps: at.gps, lap: this.lapAt(fault), others };
  });

  constructor() {
    const markers = new Map<string, Marker>();
    effect(() => {
      const map = this.page.map();
      const pins = this.pins();
      if (!map) return;
      const keys = new Set(pins.map(({ key }) => key));
      let focusLeft = false;
      markers.forEach((marker, key) => {
        if (keys.has(key)) return;
        focusLeft ||= marker.getElement() === document.activeElement;
        marker.remove();
        markers.delete(key);
      });
      // A focused pin that leaves (its fault gone from scylla's list, a new run) hands focus to the map, not <body>.
      if (focusLeft) this.focusAfterRender(() => map.getCanvas());
      pins.forEach(({ key, fault, at }, index) => {
        const marker = markers.get(key);
        if (marker) {
          marker.setLngLat(at);
          return;
        }
        // A click outside an open popover closes it, so a click on another pin only opens its own, and one on the open
        // pin closes it.
        const element = pinElement(fault, (event) => {
          this.page.openPin.set(key);
          this.popover().toggle(event);
        });
        const added = new Marker({ element, anchor: 'bottom' }).setLngLat(at).addTo(map);
        // MapLibre appends each marker, but a pin goes before the next one in time, so the newest is on top and Tab
        // walks the run in the order its faults began.
        pins
          .slice(index + 1)
          .map(({ key }) => markers.get(key)?.getElement())
          .find(Boolean)
          ?.before(element);
        // Tab reaches every pin, also one outside the map's view, so the map pans to show the pin that takes focus.
        element.addEventListener('focus', () => {
          if (!map.getBounds().contains(added.getLngLat())) map.panTo(added.getLngLat());
        });
        markers.set(key, added);
      });
    });
    // Laps can stack their pins at one corner, so the ticked laps' go on top, where they can be opened.
    effect(() => {
      if (!this.page.map()) return;
      const ticked = this.page.tickedLaps();
      this.pins().forEach(({ key, fault }) => {
        const inTicked = ticked.some(({ live, lap }) => lapFaults([fault], lap.startMs, live ? Infinity : lap.endMs).length);
        markers.get(key)?.getElement().toggleAttribute('data-ticked', inTicked);
      });
    });
    // While a timing line is being placed, a click on a pin should place the line's end, and Escape only cancel
    // placing, so the pins are out of reach of the pointer and of Tab.
    effect(() => {
      this.pins();
      const placing = !!this.page.placing();
      markers.forEach((marker) => (marker.getElement().inert = placing));
    });
    // The open pin is ringed by the popover's own state, so the ring goes however the popover closes. A new pin is
    // never the open one: a popover closes with its pin.
    effect(() => {
      const open = this.popover().isOpen() ? this.page.openPin() : null;
      markers.forEach((marker, key) => marker.getElement().setAttribute('aria-expanded', String(key === open)));
    });
    // The popover follows its pin as the map moves under it, and closes once the pin leaves the map's view, so it never
    // stands beside another pin. It listens from when it opens, after the pin's marker does, so it moves once the pin
    // has.
    effect((onCleanup) => {
      const map = this.page.map();
      const key = this.popover().isOpen() ? this.page.openPin() : null;
      const marker = key === null ? undefined : markers.get(key);
      if (!map || !marker) return;
      const follow = () => {
        if (map.getBounds().contains(marker.getLngLat())) this.popover().reposition();
        else this.closeToMap(map);
      };
      map.on('move', follow);
      onCleanup(() => map.off('move', follow));
    });
    // However the popover closes (its pin, Escape, a click outside, its ×), no pin's is open.
    effect(() => {
      if (!this.popover().isOpen()) this.page.openPin.set(null);
    });
    // A pin that leaves the map (Fault pins off, its fault gone from scylla's list, a new run) takes its popover along.
    effect(() => {
      if (!this.details()) untracked(() => this.closeToMap(this.page.map()));
    });
  }

  /**
   * Closes the popover of a pin that has left the map or its view. Focus in it goes to the map, not back to the pin,
   * which is gone, or would pan the map back to it as it took focus.
   */
  private closeToMap(map: MapLibreMap | undefined) {
    const popover = this.popover();
    if (!popover.isOpen()) return;
    // With nothing else in it to focus, its panel holds the focus
    const panel = this.content()?.nativeElement.closest('[role="dialog"]');
    const active = document.activeElement;
    const focusIn = !active || active === document.body || !!panel?.contains(active);
    if (map && focusIn)
      this.focusAfterRender(
        () => map.getCanvas(),
        () => popover.hide()
      );
    else popover.hide();
  }

  protected openInFaults(fault: FaultData) {
    this.faultService.selectFault(fault);
    this.router.navigate([appRoutes.faultsGraphRoute()]);
  }

  /**
   * The lap the fault began in, as "lap · its time · how far in": the completed lap holding it, or the lap being
   * driven, with no time yet; none before the first start crossing or in a lap scylla didn't time
   */
  private lapAt(fault: FaultData) {
    const timeMs = fault.occurredAt.getTime();
    const laps = this.page.laps();
    // As lapFaults counts a lap's faults: from its start up to (not including) its end
    const index = laps.findIndex(({ startMs, endMs }) => startMs <= timeMs && timeMs < endMs);
    if (index >= 0)
      return `${index + 1} · ${formatMs(laps[index].durationMs)} · ${seconds(timeMs - laps[index].startMs)} in`;
    const live = this.page.live();
    return live && timeMs >= live.startMs ? `${laps.length + 1} · ${seconds(timeMs - live.startMs)} in` : null;
  }
}
