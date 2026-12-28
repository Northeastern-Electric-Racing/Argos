import { computed, effect, inject } from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { ExpressionSpecification, Marker } from 'maplibre-gl';
import { asyncScheduler, throttleTime } from 'rxjs';
import Theme from 'src/services/theme.service';
import { tw } from 'src/ui/recipes/tw';
import { lineGeoJson, traceGeoJson } from 'src/utils/map.utils';
import { Fix } from 'src/utils/types.utils';
import { focusGradient } from '../color-by';
import { MapPageService, sameJson } from '../map-page.service';
import { Overlay } from './overlay';

// Four times as often as the trace, keeping close behind the car, as this line is what's looked at while a lap is ticked
export const LAP_LINES_REDRAW_MS = 250;

// The ghost's label: its dash, then "Lap 5 · ghost", a few px over its line. It lets the pointer through to the map.
// font-sans, as MapLibre sets a font of its own on what's in the map.
const LABEL_CLASS = tw(
  'pointer-events-none flex items-center gap-1.5 rounded-sm border border-solid border-border-strong bg-surface-2 px-1.5 py-0.5 font-sans text-xs leading-3.5 whitespace-nowrap text-fg'
);
const LABEL_GAP_PX = 6;
// The label's swatch, a short piece of the ghost's dashed line
const SWATCH = `<svg width="16" height="2" viewBox="0 0 16 2" fill="none"><path d="M0 1H2.4M5.6 1H10.4M13.6 1H16" stroke="${Theme.fg}" stroke-width="2"/></svg>`;

/** The line's northernmost point, at the top of the map as it's drawn */
const northernmost = (line: Fix[]) => line.reduce<Fix | null>((top, fix) => (!top || fix.lat > top.lat ? fix : top), null);

/**
 * The ticked laps' lines (MapPageService's tickedLines), in place of the run's trace (trace.layer.ts): the focus, wide,
 * in Color by's colors (color-by.ts), and the ghost, a thin dash: light on the dark map, and dark over the focus, as its
 * colors while comparing are too light for a light dash to show. With two ticked, a label names the ghost on the map.
 * Screen readers skip it, as Compare's columns already name both laps.
 */
export const lapLinesOverlay: Overlay<'lap-focus' | 'lap-ghost'> = {
  sources: ['lap-focus', 'lap-ghost'],
  // For its line-gradient. Not the ghost: along a measured line, MapLibre's dashes stretch with the zoom and the lap's
  // length
  lineMetrics: 'lap-focus',
  // The ghost's light dashes are under the focus, so they show only where the laps part. Its dark ones are over the focus,
  // in the light ones' gaps, so elsewhere they blend into the map. To stay in the gaps they need the light ones' width
  // and length in all: MapLibre measures dashes in line widths, on then off.
  layers: [
    {
      id: 'lap-ghost',
      type: 'line',
      source: 'lap-ghost',
      layout: { 'line-join': 'round' },
      paint: { 'line-color': Theme.fg, 'line-width': 2, 'line-dasharray': [0, 2, 3, 0] }
    },
    {
      id: 'lap-focus',
      type: 'line',
      source: 'lap-focus',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      // The color until it has a gradient
      paint: { 'line-color': Theme.fgMuted, 'line-width': 7 }
    },
    {
      id: 'lap-ghost-over-focus',
      type: 'line',
      source: 'lap-ghost',
      layout: { 'line-join': 'round' },
      paint: { 'line-color': Theme.page, 'line-width': 2, 'line-dasharray': [2, 3] }
    }
  ],
  draw: (setOverlay) => {
    const page = inject(MapPageService);
    const element = document.createElement('div');
    element.className = LABEL_CLASS;
    element.setAttribute('aria-hidden', 'true');
    element.innerHTML = SWATCH;
    const name = element.appendChild(document.createElement('span'));
    const label = new Marker({ element, anchor: 'bottom', offset: [0, -LABEL_GAP_PX] });
    // The ghost's number, which the live lap's fixes don't change. None while a line is placed, as the banner saying
    // what to click can lie over the label.
    const ghost = computed(() => (page.placing() ? null : page.tickedLaps()[1]?.number ?? null));
    // Redrawn only when its colors change
    const gradient = computed(() => focusGradient(page.tickedLines()[0], page.tickedLaps()[0], page.colorScale()), {
      equal: sameJson
    });
    // The gradient of the lines last drawn. It's set once MapLibre has them in its tiles: set along with them, as a lap
    // ends, it would paint the ended lap in the next one's colors for a frame or two.
    let drawnGradient: (number | string)[] = [];
    effect(() => {
      const map = page.map();
      map?.on('sourcedata', ({ sourceId, tile, isSourceLoaded }) => {
        if (sourceId !== 'lap-focus' || !tile || !isSourceLoaded) return;
        // Without a gradient (no focus, or one too short to measure yet), the focus draws in its gray line-color
        const expression = ['interpolate', ['linear'], ['line-progress'], ...drawnGradient] as ExpressionSpecification;
        map.setPaintProperty('lap-focus', 'line-gradient', drawnGradient.length ? expression : undefined);
      });
    });
    toObservable(computed(() => ({ map: page.map(), lines: page.tickedLines(), ghost: ghost(), gradient: gradient() })))
      .pipe(throttleTime(LAP_LINES_REDRAW_MS, asyncScheduler, { leading: true, trailing: true }), takeUntilDestroyed())
      .subscribe(({ map, lines, ghost, gradient }) => {
        const ghostLine = lines[1] ?? [];
        // The focus is one line, gaps and all, for its gradient, which clears its GPS gaps (map.utils' lineGeoJson)
        const focus = lines.slice(0, 1).filter((line) => line.length > 0);
        setOverlay(map, 'lap-focus', { type: 'FeatureCollection', features: focus.map(lineGeoJson) });
        setOverlay(map, 'lap-ghost', traceGeoJson(ghostLine));
        drawnGradient = gradient;
        const top = northernmost(ghostLine);
        if (!map || !top || ghost === null) {
          label.remove();
          return;
        }
        name.textContent = `Lap ${ghost} · ghost`;
        label.setLngLat(top);
        // Added once: adding it again on every redraw would put it over the map's other markers
        if (!element.isConnected) label.addTo(map);
      });
  }
};
