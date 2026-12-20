import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { tw } from 'src/ui/recipes/tw';
import { css } from '../color-by';
import { MapPageService, sameJson } from '../map-page.service';

/**
 * The map key, over the map's top-left corner: what the colors on the ticked laps' lines mean, and nothing
 * while there are none. Read-only, as a legend is: the settings that change them are in View options.
 */
@Component({
  selector: 'map-key',
  templateUrl: './map-key.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export default class MapKeyComponent {
  private page = inject(MapPageService);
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
  // As the other readouts' panel (readoutClass), but in a column: the title over the scale
  protected readonly scaleKeyClass = tw('flex flex-col gap-2 rounded-md bg-panel px-3 py-1.5 whitespace-nowrap');
}
