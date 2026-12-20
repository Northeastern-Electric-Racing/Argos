import { computed, inject } from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { asyncScheduler, throttleTime } from 'rxjs';
import Theme from 'src/services/theme.service';
import { traceGeoJson } from 'src/utils/map.utils';
import { MapPageService } from '../map-page.service';
import { Overlay } from './overlay';

// MapLibre re-tiles the whole line on each redraw, too costly at GPS rates up to 10 Hz.
const TRACE_REDRAW_MS = 1_000;

/**
 * The end of the run's GPS trace (MapPageService's recentTrace), in gray, while no lap is ticked; the ticked laps' lines
 * (lap-lines.layer.ts) stand in for it, wider, as they have a value to show
 */
export const traceOverlay: Overlay<'trace'> = {
  sources: ['trace'],
  layers: [
    {
      id: 'trace',
      type: 'line',
      source: 'trace',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': Theme.fgMuted, 'line-width': 4 }
    }
  ],
  draw: (setOverlay) => {
    const page = inject(MapPageService);
    const ticking = computed(() => page.tickedLaps().length > 0);
    toObservable(computed(() => ({ map: page.map(), trace: ticking() ? [] : page.recentTrace() })))
      .pipe(throttleTime(TRACE_REDRAW_MS, asyncScheduler, { leading: true, trailing: true }), takeUntilDestroyed())
      .subscribe(({ map, trace }) => setOverlay(map, 'trace', traceGeoJson(trace)));
  }
};
