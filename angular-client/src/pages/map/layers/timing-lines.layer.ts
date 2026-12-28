import { effect, inject, signal, untracked } from '@angular/core';
import { LayerSpecification, Map as MapLibreMap, Marker } from 'maplibre-gl';
import Theme from 'src/services/theme.service';
import { tw } from 'src/ui/recipes/tw';
import { LINES, LINE_ENDS, LineSpec, draftLineGeoJson, fromLngLat, linesGeoJson } from 'src/utils/map.utils';
import { TimingLine } from 'src/utils/types.utils';
import { MapPageService } from '../map-page.service';
import { Overlay } from './overlay';

// No scale: MapLibre positions markers with transform, which scale would multiply, moving the marker off the cursor.
// Its ::after makes the target 24px, twice what shows.
const LINE_END_CLASS = tw(
  'size-3 rounded-full after:absolute after:-inset-1.5 hover:ring-3 hover:ring-fg/40 data-dragging:ring-4 data-dragging:ring-fg'
);

/**
 * The selected track's start and finish lines, with an end marker to drag at each end, and the line being placed,
 * from its first end to the cursor
 */
export const timingLinesOverlay: Overlay<'lines' | 'draft'> = {
  sources: ['lines', 'draft'],
  layers: [
    ...LINES.map(
      ({ kind, color }): LayerSpecification => ({
        id: `${kind}-line`,
        type: 'line',
        source: 'lines',
        filter: ['==', ['get', 'kind'], kind],
        layout: { 'line-cap': 'round' },
        paint: { 'line-color': color, 'line-width': 4 }
      })
    ),
    {
      id: 'draft-line',
      type: 'line',
      source: 'draft',
      filter: ['==', ['geometry-type'], 'LineString'],
      paint: { 'line-color': Theme.fg, 'line-width': 2, 'line-dasharray': [2, 2] }
    },
    {
      id: 'draft-end',
      type: 'circle',
      source: 'draft',
      filter: ['==', ['geometry-type'], 'Point'],
      paint: { 'circle-radius': 6, 'circle-color': Theme.fg, 'circle-stroke-color': Theme.page, 'circle-stroke-width': 2 }
    }
  ],
  draw: (setOverlay) => {
    const page = inject(MapPageService);
    const draggedMarker = signal<Marker | null>(null);
    const lineEndMarkers = new Map<string, Marker>();

    const lineEndMarker = (map: MapLibreMap, spec: LineSpec, end: keyof TimingLine) => {
      const element = document.createElement('div');
      element.className = LINE_END_CLASS;
      element.style.background = spec.color;
      // MapLibre drags a marker with any button, so a right drag would move the end, and could leave it stuck to the
      // pointer until the next click saved it there. So only a left press reaches the map; a right click still opens
      // the right-click menu (MapContextMenuComponent).
      element.addEventListener('mousedown', (event) => {
        if (event.button !== 0) event.stopPropagation();
      });
      const marker = new Marker({ element, draggable: true });
      const markerPoint = () => fromLngLat(marker.getLngLat());
      marker.on('dragstart', () => {
        element.dataset['dragging'] = '';
        draggedMarker.set(marker);
      });
      marker.on('drag', () => {
        const point = markerPoint();
        const track = page.selectedTrack();
        const line = track?.[spec.field];
        // No fix, as the lines' point nearest it isn't where the end goes, and its readout would cover the track there
        page.cursor.set({ point, fix: null });
        if (track && line) setOverlay(map, 'lines', linesGeoJson({ ...track, [spec.field]: { ...line, [end]: point } }));
      });
      marker.on('dragend', async () => {
        delete element.dataset['dragging'];
        draggedMarker.set(null);
        const point = markerPoint();
        if (await page.editLine(spec, (line) => line && { ...line, [end]: point })) return;
        const track = page.selectedTrack();
        const line = track?.[spec.field];
        if (line) marker.setLngLat(line[end]);
        setOverlay(map, 'lines', linesGeoJson(track));
      });
      return marker;
    };

    effect(() => {
      const map = page.map();
      const track = page.selectedTrack();
      if (!map) return;
      setOverlay(map, 'lines', linesGeoJson(track));
      // Another engineer's save must not pull the end being dragged out from under the cursor.
      const dragged = untracked(draggedMarker);
      LINES.forEach((spec) =>
        LINE_ENDS.forEach((end) => {
          const key = `${spec.kind}-${end}`;
          const line = track?.[spec.field];
          const marker = lineEndMarkers.get(key);
          if (!line) {
            // A removed marker never fires dragend.
            if (marker === dragged) draggedMarker.set(null);
            marker?.remove();
            lineEndMarkers.delete(key);
          } else if (!marker) lineEndMarkers.set(key, lineEndMarker(map, spec, end).setLngLat(line[end]).addTo(map));
          else if (marker !== dragged) marker.setLngLat(line[end]);
        })
      );
    });
    // The cursor moves the draft line only while one is being placed; the rest of the time its moves redraw nothing.
    // While the right-click menu is open, its point is drawn as the first end it would place, to show where "here" is.
    effect(() => {
      const pendingEnd = page.pendingEnd();
      const firstEnd = pendingEnd ?? page.contextMenu()?.point ?? null;
      setOverlay(page.map(), 'draft', draftLineGeoJson(firstEnd, pendingEnd && (page.cursor()?.point ?? null)));
    });
    effect(() => {
      const map = page.map();
      if (map) map.getCanvas().style.cursor = page.placing() ? 'crosshair' : draggedMarker() ? 'grabbing' : '';
    });
  }
};
