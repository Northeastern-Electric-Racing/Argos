import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  viewChild
} from '@angular/core';
import { Marker } from 'maplibre-gl';
import { tw } from 'src/ui/recipes/tw';
import { fixed, signed } from 'src/utils/lap-timer.types';
import { LapProfile } from 'src/utils/types.utils';
import { MEASURES, profileIndexAt, unmeasured, valueAt } from '../color-by';
import LapLabelComponent from '../lap-label/lap-label.component';
import { ColorBy, MapPageService, TickedLap, untimed } from '../map-page.service';

type Series = (typeof MEASURES)['speed']['series'];
/** The readout's rows, always in this order: what Color by can show, then Pack temp, which it can't */
const ROWS: { measure: ColorBy | null; title: string; unit: string; digits: number; series: Series }[] = [
  ...(['speed', 'hv'] as const).map((measure) => ({ ...MEASURES[measure], measure, digits: 0 })),
  { measure: null, title: 'Pack temp', unit: '°C', digits: 1, series: (profile: LapProfile) => profile.packTempC }
];

// How far the panel keeps from the map's top and sides, and from the hovered point's edge (its mr-2 and ml-2)
const EDGE_PX = 8;
const GAP_PX = 8;
// How far it keeps from the map's foot: above the cursor's coordinates, which lie over the foot's left end and would
// cover its last row
const FOOT_PX = 42;

/**
 * The hover readout: hovering a ticked lap's line marks the point and shows, beside it, how far into the lap it is and
 * the lap's Speed, HV power and Pack temp there, with what Color by shows in bold. While comparing, it's a grid like
 * Compare's: both laps at that distance from the start line, whichever line is hovered, and the focus less the ghost.
 * The point is the nearest on a ticked line to the cursor (MapPageService's cursorAt). Its time into the lap places it
 * in the lap's profile, which gives the distance and the values, so they agree with the line's colors (color-by.ts).
 *
 * It gives way to a timing line being placed, the right-click menu and a fault pin's popover. It's a MapLibre marker,
 * so it stays on its point as the map moves, and the pointer passes through it.
 */
@Component({
  selector: 'map-hover-readout',
  templateUrl: './hover-readout.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LapLabelComponent],
  // MapLibre moves the point into the map to show it, so what's left here never shows
  host: { class: 'hidden' }
})
export default class HoverReadoutComponent {
  private page = inject(MapPageService);
  private point = viewChild.required<ElementRef<HTMLElement>>('point');
  private panel = viewChild.required<ElementRef<HTMLElement>>('panel');

  protected readonly readout = computed(() => {
    const [fix, ticked] = [this.page.cursor()?.fix, this.page.tickedLaps()];
    if (!fix || this.page.placing() || this.page.contextMenu() || this.page.openPin()) return null;
    // The lap whose line it's on, by time, as the lines are cut from the trace by time
    const hovered = ticked.find(({ live, lap }) => lap.startMs <= fix.timeMs && (live || fix.timeMs <= lap.endMs));
    if (!hovered || hovered.lap.profile.elapsedMs.length === 0 || unmeasured(hovered, fix.timeMs)) return null;
    const { profile } = hovered.lap;
    const index = profileIndexAt(profile, fix.timeMs - hovered.lap.startMs);
    const [focus, ghost] = ticked;
    // An untimed live lap has no same point on the other lap, so only the hovered lap reads, as in Compare
    const at = (lap: TickedLap, series: Series) =>
      !untimed(focus) || lap === hovered ? valueAt(series(lap.lap.profile), index) : null;
    const colorBy = this.page.colorBy();
    return {
      fix,
      distance: `${((index * profile.stepM) / 1000).toFixed(2)} km`,
      laps: ghost ? { focus, ghost } : null,
      rows: ROWS.map(({ measure, title, unit, digits, series }) => {
        const format = (value: number | null) => (value === null ? '—' : `${fixed(value, digits)} ${unit}`);
        // A row is bold where it colors the line: by its value, or while comparing by its difference
        const value = at(focus, series);
        if (!ghost) return { title, bold: measure === colorBy && value !== null, cells: [format(value)] };
        const other = at(ghost, series);
        const delta = value === null || other === null ? null : value - other;
        const cells = [format(value), format(other), delta === null ? '—' : signed(digits, ` ${unit}`)(delta)];
        return { title, bold: measure === colorBy && delta !== null, cells };
      })
    };
  });

  // The hovered point: a light dot in a dark ring, so it shows on any color of line, over the fault pins (z-1, z-2)
  protected readonly pointClass = tw(
    'pointer-events-none z-3 size-3.75 rounded-full border-3 border-solid border-surface-1 bg-fg'
  );
  // The panel, GAP_PX off the point; the constructor's effect places it.
  // font-sans, as MapLibre sets a font of its own on what's in the map
  protected readonly panelClass = tw(
    'absolute flex flex-col gap-1.5 rounded-md border border-solid border-border-strong bg-panel px-3 py-2.5 font-sans text-xs leading-3.5 whitespace-nowrap text-fg-label tabular-nums shadow-overlay'
  );
  // Color by's row (data-bold) is bold, its name too and as bright as its value
  protected readonly classes = {
    distance: tw('m-0 text-sm leading-4 font-bold text-fg'),
    // One lap: each name, then its value at the right. Both layouts keep their width, whatever the values
    rows: tw('m-0 grid w-40 grid-cols-[1fr_auto] gap-x-2 gap-y-1.5'),
    name: tw('m-0 p-0 text-left font-normal data-bold:font-bold data-bold:text-fg'),
    value: tw('m-0 p-0 text-right text-fg data-bold:font-bold'),
    // Comparing: Compare's columns, each row as far under the last as one lap's
    table: tw('w-70 border-collapse [&_tbody_:is(th,td)]:pt-1.5'),
    distanceHeader: tw('w-19 p-0 text-left text-sm leading-4 font-bold text-fg'),
    lapHeader: tw('w-16.5 p-0 text-right font-medium'),
    deltaHeader: tw('w-18 p-0 text-right font-medium')
  };

  constructor() {
    // The marker, made once the point has rendered; it's on the map only while there's a readout
    let marker: Marker | null = null;
    let shown = false;
    inject(DestroyRef).onDestroy(() => marker?.remove());
    afterRenderEffect(() => {
      const [map, readout] = [this.page.map(), this.readout()];
      const [point, panel] = [this.point().nativeElement, this.panel().nativeElement];
      if (!map || !readout) {
        marker?.remove();
        shown = false;
        return;
      }
      marker ??= new Marker({ element: point });
      marker.setLngLat(readout.fix);
      if (!shown) marker.addTo(map);
      shown = true;
      const { x, y } = map.project(readout.fix);
      const { clientWidth, clientHeight } = map.getContainer();
      // Without the point's ring, as its panel's left and top count from inside that
      const [radius, width, height] = [point.clientWidth / 2, panel.offsetWidth, panel.offsetHeight];
      // Left of the point, or right of it where that would cross the map's left edge. With room on neither side, as when
      // comparing on a narrow map, below the point, or above it at the map's foot
      const [leftOf, rightOf] = [x - radius - GAP_PX - width, x + radius + GAP_PX];
      const left = leftOf < EDGE_PX ? Math.min(rightOf, clientWidth - EDGE_PX - width) : leftOf;
      const [above, below] = [y - radius - GAP_PX - height, y + radius + GAP_PX];
      const lowest = clientHeight - FOOT_PX - height;
      const beside = left === leftOf || left === rightOf;
      const wanted = beside ? y - height / 2 : below > lowest ? above : below;
      // Inside the map's top and bottom, and below the map key, which lies over the map's top left
      const key = document.querySelector<HTMLElement>('map-key');
      const underKey = key && left < key.offsetLeft + key.offsetWidth + GAP_PX;
      const highest = underKey ? key.offsetTop + key.offsetHeight + GAP_PX : EDGE_PX;
      const top = Math.min(Math.max(wanted, highest), lowest);
      panel.style.left = `${left - (x - radius)}px`;
      panel.style.top = `${top - (y - radius)}px`;
    });
  }
}
