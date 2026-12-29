import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { UiIconComponent } from 'src/ui/icon/icon.component';
import { cx, tw } from 'src/ui/recipes/tw';
import { css } from '../color-by';
import { focusBrakingPoints } from '../layers/braking-points.layer';
import { readoutClass } from '../map.classes';
import { MapPageService, sameJson } from '../map-page.service';

/**
 * The map key, over the map's top-left corner: what the colors and the ▼ on the ticked laps' lines mean, and nothing
 * while neither is drawn. Read-only, as a legend is: the settings that change them are in View options.
 */
@Component({
  selector: 'map-key',
  templateUrl: './map-key.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [UiIconComponent]
})
export default class MapKeyComponent {
  private page = inject(MapPageService);
  // The ▼ entry shows only while braking points are drawn, so not for a lap without any
  protected readonly brakingPoints = computed(() => focusBrakingPoints(this.page).length > 0);
  /**
   * The scale Color by colors the focus line on (color-by.ts), ready to draw: its title, its bar, its ticks (each
   * placed by how far along the bar it is, the unit on the last, a difference's signed), and what the difference's ends
   * say. The first and last labels sit inside the bar's ends, the others are centered on their tick.
   */
  protected readonly scale = computed(
    () => {
      const scale = this.page.colorScale();
      if (!scale) return null;
      const { title, unit, ticks, stops, ends, clipped } = scale;
      const [low, high] = [ticks[0], ticks[ticks.length - 1]];
      const percent = (value: number) => ((value - low) / (high - low)) * 100;
      const last = ticks.length - 1;
      // An end's color is also every value's past it
      const bound = (index: number) => (!clipped ? '' : index === 0 ? '≤' : index === last ? '≥' : '');
      return {
        title,
        bar: `linear-gradient(to right, ${stops.map(([value, rgb]) => `${css(rgb)} ${percent(value)}%`).join(', ')})`,
        ticks: ticks.map((value, index) => ({
          percent: percent(value),
          label: `${bound(index)}${ends && value > 0 ? '+' : ''}${value}${index === last ? ` ${unit}` : ''}`,
          shift: index === 0 ? '' : index === last ? tw('-translate-x-full') : tw('-translate-x-1/2')
        })),
        ends
      };
    },
    { equal: sameJson }
  );
  protected readonly keyClass = cx(readoutClass, tw('px-3 py-1.5 whitespace-nowrap text-fg-label'));
  // As the other readouts' panel (readoutClass), but in a column: the title over the scale
  protected readonly scaleKeyClass = tw('flex flex-col gap-2 rounded-md bg-panel px-3 py-1.5 whitespace-nowrap');
  /**
   * The ▼ as the map draws it (braking-points.layer.ts): outlined in the page color, so it reads by its shape on any
   * line color. The icon fills with currentColor, and its stroke is the outline. The SVG is a block, so it fills the
   * box instead of sitting on a taller text line.
   */
  protected readonly brakingPointClass = tw('h-3.5 w-4 fill-current stroke-page text-fg *:block');
}
