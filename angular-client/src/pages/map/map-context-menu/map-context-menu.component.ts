import { Menu, MenuItem } from '@angular/aria/menu';
import { CdkConnectedOverlay, ConnectedPosition } from '@angular/cdk/overlay';
import { ChangeDetectionStrategy, Component, ElementRef, effect, inject, viewChild, viewChildren } from '@angular/core';
import { MapMouseEvent } from 'maplibre-gl';
import { injectFocusAfterRender } from 'src/ui/focus/focus-after-render';
import { menuItemClass, menuPanelClass } from 'src/ui/recipes/menu';
import { LINES, LineSpec, fromLngLat } from 'src/utils/map.utils';
import { Coordinate } from 'src/utils/types.utils';
import { MapPageService } from '../map-page.service';

// The menu hangs beside the point, clear of the line end drawn there. It opens down and to the right, flipping up near
// the window's bottom and left near its right edge.
const POSITIONS: ConnectedPosition[] = [
  { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'top', offsetX: 10, offsetY: 8 },
  { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'bottom', offsetX: 10, offsetY: -8 },
  { originX: 'start', originY: 'top', overlayX: 'end', overlayY: 'top', offsetX: -10, offsetY: 8 },
  { originX: 'start', originY: 'top', overlayX: 'end', overlayY: 'bottom', offsetX: -10, offsetY: -8 }
];

/**
 * The map's right-click menu (a long press on touch): "Place start line here" and "Place finish line here" start
 * placing that line with its first end at the point (MapPageService.placeFrom), and the next map click places the
 * second. The keyboard's way to the same is the Track tab's Place buttons. Like them, it's offered with a track
 * selected, and not while a line is being placed, when the map's clicks place ends. An Angular Aria menu in a CDK
 * overlay, as Argos's other menus are, but hung from a point with no trigger, so this component opens and closes it.
 */
@Component({
  selector: 'map-context-menu',
  templateUrl: './map-context-menu.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CdkConnectedOverlay, Menu, MenuItem],
  host: { class: 'contents', '(document:contextmenu)': 'openOnLineEnd($event)' }
})
export default class MapContextMenuComponent {
  protected page = inject(MapPageService);
  // The menu renders in here, inside the page's <main>, where screen readers look for the page's content, as Argos's
  // other menus do beside their buttons: a point on the map has no element to render beside
  protected readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  protected readonly lines = LINES;
  protected readonly positions = POSITIONS;
  protected readonly panelClass = menuPanelClass;
  protected readonly itemClass = menuItemClass;
  private panel = viewChild<ElementRef<HTMLElement>>('panel');
  private items = viewChildren(MenuItem);
  private focusAfterRender = injectFocusAfterRender();

  constructor() {
    effect(() => {
      const map = this.page.map();
      if (!map) return;
      // MapLibre fires contextmenu for a right click as the button lifts, so not after a right-drag, and for a long
      // press on touch. Listening to it also keeps the browser's own menu off the map.
      map.on('contextmenu', ({ lngLat, originalEvent }) => this.open(fromLngLat(lngLat), originalEvent));
      // The menu stays put on the screen, so once the map moves under it, it would place the end somewhere else.
      map.on('movestart', () => this.close());
      // A long press opens it with the finger still down, and lifting it would click the map, whose canvas takes focus,
      // which closes the menu. A later touch on the map closes it first, so that touch's click goes through.
      map.on('touchstart', () => this.close());
      map.on('touchend', ({ originalEvent }) => {
        if (this.page.contextMenu()) originalEvent.preventDefault();
      });
    });
  }

  // A right press on a line's end never reaches the map, so that it can't drag the end (timing-lines.layer.ts).
  // MapLibre may then not fire contextmenu, and the browser's own menu would open. Should it fire too, both open the
  // same menu.
  protected openOnLineEnd(event: MouseEvent) {
    const map = this.page.map();
    if (!map || !(event.target as Element).closest('.maplibregl-marker-draggable')) return;
    event.preventDefault();
    this.open(fromLngLat(new MapMouseEvent('contextmenu', map, event).lngLat), event);
  }

  private open(point: Coordinate, { clientX, clientY }: MouseEvent) {
    if (!this.page.selectedTrack() || this.page.placing()) return;
    this.page.contextMenu.set({ point, x: clientX, y: clientY });
    // The first item takes focus, as in a menu opened from a button, so the arrow keys and Enter work at once
    this.focusAfterRender(() => this.items()[0]?.element);
  }

  protected place(spec: LineSpec, point: Coordinate) {
    this.close();
    this.page.placeFrom(spec, point);
  }

  // Like any menu, it closes once focus leaves it: Tab, a click elsewhere on the page or the map (whose canvas takes
  // focus), or a right click elsewhere on the map (which opens it there instead).
  protected leave(event: FocusEvent) {
    if (!this.panel()?.nativeElement.contains(event.relatedTarget as Node | null)) this.close();
  }

  protected close() {
    // Focus in the menu (Esc, an item chosen) goes back to the map it was opened on, not to <body> as the menu goes.
    if (this.panel()?.nativeElement.contains(document.activeElement))
      this.focusAfterRender(() => this.page.map()?.getCanvas());
    this.page.contextMenu.set(null);
  }
}
