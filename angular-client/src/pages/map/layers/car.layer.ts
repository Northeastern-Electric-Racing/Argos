import { effect, inject } from '@angular/core';
import Theme from 'src/services/theme.service';
import { pointGeoJson } from 'src/utils/map.utils';
import { MapPageService } from '../map-page.service';
import { Overlay } from './overlay';

/**
 * The car, at the trace's newest fix
 */
export const carOverlay: Overlay<'car'> = {
  sources: ['car'],
  layers: [
    {
      id: 'car',
      type: 'circle',
      source: 'car',
      paint: {
        'circle-radius': 7,
        'circle-color': Theme.accent,
        'circle-stroke-color': Theme.fg,
        'circle-stroke-width': 2
      }
    }
  ],
  draw: (setOverlay) => {
    const page = inject(MapPageService);
    effect(() => setOverlay(page.map(), 'car', pointGeoJson(page.trace().at(-1) ?? null)));
  }
};
