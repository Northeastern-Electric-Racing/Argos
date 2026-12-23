import { ChangeDetectionStrategy, Component, ElementRef, effect, inject } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { Tab, TabContent, TabList, TabPanel, Tabs } from '@angular/aria/tabs';
import { Map as MapLibreMap } from 'maplibre-gl';
import SidebarToggleComponent from 'src/components/sidebar-toggle/sidebar-toggle.component';
import { injectFocusAfterRender } from 'src/ui/focus/focus-after-render';
import { injectIsMobile } from 'src/ui/layout/mobile';
import { tw } from 'src/ui/recipes/tw';
import { fromLngLat } from 'src/utils/map.utils';
import FaultPinsComponent from './fault-pins/fault-pins.component';
import HoverReadoutComponent from './hover-readout/hover-readout.component';
import LapsPanelComponent from './laps-panel/laps-panel.component';
import { drawOverlays } from './layers/overlays';
import MapCanvasComponent from './map-canvas/map-canvas.component';
import MapKeyComponent from './map-key/map-key.component';
import { readoutClass } from './map.classes';
import MapContextMenuComponent from './map-context-menu/map-context-menu.component';
import { MapPageService } from './map-page.service';
import { SIDEBAR_PX } from './laps-columns';
import SidebarHandleComponent from './sidebar-handle/sidebar-handle.component';
import ColumnsMenuComponent from './columns-menu/columns-menu.component';
import StaleBannerComponent from './stale-banner/stale-banner.component';
import TrackPanelComponent from './track-panel/track-panel.component';
import ViewOptionsComponent from './view-options/view-options.component';

/**
 * The map page: the run's trace on the offline map, and a sidebar with two tabs, Track to set up the track's timing
 * lines and Laps to see and compare its laps. The page's state is MapPageService's, which every part reads. What the
 * map draws is in layers/, one file per overlay; the fault pins, the hover readout, the right-click menu and the map
 * key are components over it.
 */
@Component({
  selector: 'map',
  templateUrl: './map.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    SidebarToggleComponent,
    MapCanvasComponent,
    FaultPinsComponent,
    MapKeyComponent,
    HoverReadoutComponent,
    MapContextMenuComponent,
    DatePipe,
    DecimalPipe,
    Tabs,
    TabList,
    Tab,
    TabPanel,
    TabContent,
    ColumnsMenuComponent,
    SidebarHandleComponent,
    StaleBannerComponent,
    TrackPanelComponent,
    LapsPanelComponent,
    ViewOptionsComponent
  ],
  providers: [MapPageService],
  host: {
    class: 'flex h-[calc(100vh-76px)] flex-col max-md:h-dvh',
    '(document:keydown.escape)': 'page.cancelPlacing()'
  }
})
export default class MapComponent {
  protected page = inject(MapPageService);
  isMobile = injectIsMobile();
  protected readonly normalSidebarPx = SIDEBAR_PX;
  private host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private focusAfterRender = injectFocusAfterRender();
  // The header row's tabs: the selected one is brighter, over an accent underline
  protected readonly tabClass = tw(
    'flex cursor-pointer items-center border-b-2 border-solid border-transparent px-2.5 text-ctrl-sm font-bold text-fg-muted outline-none select-none hover:text-fg focus-visible:focus-ring focus-visible:-outline-offset-2 aria-selected:border-accent aria-selected:text-fg'
  );
  // Each tab's body fills the sidebar under the header row and scrolls inside it (the Laps tab's laps scroll on their
  // own, so its scroll is for a sidebar too short for its sections); inert:hidden takes the unselected one out. relative
  // holds its sr-only text, which would otherwise stretch the page.
  protected readonly tabPanel = tw('relative flex min-h-0 flex-1 flex-col overflow-y-auto inert:hidden');
  protected readonly readoutClass = readoutClass;

  constructor() {
    drawOverlays();
    // The tab also switches on its own, when the selected track gains or loses its start line. The panel it hides
    // can't keep focus, so focus in it moves to the newly selected tab instead of dropping to <body>; this runs before
    // the panels swap, while focus is still where the user left it.
    effect(() => {
      this.page.tab();
      const focused = this.host.ownerDocument.activeElement;
      if (focused?.closest('[role="tabpanel"]') && this.host.contains(focused))
        this.focusAfterRender(() => this.host.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]'));
    });
  }

  onMapLoaded(map: MapLibreMap) {
    this.page.mapLoaded(map);
    map.on('resize', () => this.page.mapResized());
    map.on('click', (event) => this.page.placeEnd(fromLngLat(event.lngLat)));
    map.on('mousemove', (event) => {
      // A marker, such as a fault pin, takes the pointer from the line under it
      const { target } = event.originalEvent;
      const onMarker = target instanceof Element && !!target.closest('.maplibregl-marker');
      this.page.cursor.set(onMarker ? null : this.page.cursorAt(map, fromLngLat(event.lngLat)));
    });
    const clearCursor = () => this.page.cursor.set(null);
    map.on('mouseout', clearCursor);
    // A map that moves leaves the pointer over another point, which only its next move tells
    map.on('movestart', (event) => {
      clearCursor();
      if (event.originalEvent) this.page.stopFollowing();
    });
    // A zoom by the wheel can start without its originalEvent, as MapLibre waits to tell a wheel from a trackpad
    map.on('wheel', () => this.page.stopFollowing());
    map.on('moveend', clearCursor);
  }
}
