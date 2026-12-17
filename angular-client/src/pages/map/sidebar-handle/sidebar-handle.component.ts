import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { SIDEBAR_PX } from '../laps-columns';
import { MapPageService } from '../map-page.service';

/** How far one press of an arrow key moves it */
const STEP_PX = 20;

/**
 * The handle on the sidebar's left edge, which widens it to show more of the laps table's columns. The page shows it
 * only while they need more than the normal width. Drag it, or focus it and press Left or Right; a double-click fits
 * every column, or goes back to the normal width.
 */
@Component({
  selector: 'map-sidebar-handle',
  templateUrl: './sidebar-handle.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    // Wide enough to grab, though only the grip on the edge is drawn. Most of it is on the sidebar's margin, clear of the
    // map's zoom buttons
    class:
      'group absolute inset-y-0 -left-2 z-3 flex w-6 cursor-col-resize touch-none items-center pl-1.5 outline-none select-none',
    role: 'separator',
    tabindex: '0',
    'aria-orientation': 'vertical',
    'aria-label': 'Sidebar width',
    '[attr.aria-valuenow]': 'page.sidebarPx()',
    '[attr.aria-valuemin]': 'minPx',
    '[attr.aria-valuemax]': 'page.maxSidebarPx()',
    '(pointerdown)': 'grab($event)',
    '(pointermove)': 'drag($event)',
    '(lostpointercapture)': 'grabbedAt = null',
    '(dblclick)': 'toggle()',
    '(keydown.arrowleft)': 'page.sizeSidebar(page.sidebarPx() + stepPx)',
    '(keydown.arrowright)': 'page.sizeSidebar(page.sidebarPx() - stepPx)'
  }
})
export default class SidebarHandleComponent {
  protected page = inject(MapPageService);
  protected readonly minPx = SIDEBAR_PX;
  protected readonly stepPx = STEP_PX;
  // Where the sidebar's right edge is from the pointer's zero while it's dragged: its width is that less the pointer's x
  protected grabbedAt: number | null = null;

  protected grab(event: PointerEvent) {
    if (event.button !== 0) return;
    // Keeps the pointer's moves coming here while it's over the map
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    this.grabbedAt = this.page.sidebarPx() + event.clientX;
  }

  protected toggle() {
    // The pointer can slip between the two clicks, and drag the sidebar a little narrower than it was fitted
    const [now, max] = [this.page.sidebarPx(), this.page.maxSidebarPx()];
    const fitted = now > SIDEBAR_PX && max - now < STEP_PX;
    this.page.sizeSidebar(fitted ? SIDEBAR_PX : max);
  }

  protected drag(event: PointerEvent) {
    if (this.grabbedAt !== null) this.page.sizeSidebar(this.grabbedAt - event.clientX);
  }
}
