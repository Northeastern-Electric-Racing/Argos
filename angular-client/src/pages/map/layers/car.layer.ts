import { effect, inject } from '@angular/core';
import Theme from 'src/services/theme.service';
import { pointGeoJson } from 'src/utils/map.utils';
import { MapPageService } from '../map-page.service';
import { Overlay } from './overlay';

/**
 * The car, at the trace's newest fix: red, or gray while GPS is stale, as it then stands where it was last seen. The
 * gray is darker than the trace and lap lines, so the car doesn't vanish into them. The point itself says whether it's
 * stale, so going stale redraws one point only.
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
        'circle-color': ['case', ['get', 'stale'], Theme.indicatorOff, Theme.accent],
        'circle-stroke-color': Theme.fg,
        'circle-stroke-width': 2
      }
    }
  ],
  draw: (setOverlay) => {
    const page = inject(MapPageService);
    effect(() => setOverlay(page.map(), 'car', pointGeoJson(page.trace().at(-1) ?? null, { stale: page.gpsStale() })));
  }
};
