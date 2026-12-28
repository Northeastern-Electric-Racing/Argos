import { ErrorHandler, computed, effect, inject, signal } from '@angular/core';
import Theme from 'src/services/theme.service';
import { UiIconRegistry } from 'src/ui/icon/icon-registry';
import { pointsGeoJson } from 'src/utils/map.utils';
import { Fix } from 'src/utils/types.utils';
import { MapPageService, sameJson } from '../map-page.service';
import { Overlay } from './overlay';

const BRAKING_POINT_IMAGE = 'braking-point';
// The ▼'s size in CSS px, as the map key draws it (h-3.5 w-4): its icon's viewBox
const BRAKING_POINT_WIDTH = 16;
const BRAKING_POINT_HEIGHT = 14;

/**
 * The braking points to draw: the focus lap's (the live lap's so far while it's ticked). The ghost's aren't drawn, as
 * one ▼ for both laps couldn't say which lap braked where.
 */
export const focusBrakingPoints = (page: MapPageService): Fix[] => page.tickedLaps()[0]?.detail?.brakingPoints ?? [];

/**
 * A ▼ where the driver started braking on the focus lap; scylla finds where from the front brake pressure. A symbol
 * layer, so the ▼ stay under the timing lines and the car (an HTML marker would cover them), and the pointer passes
 * through to the map. Its image is the map key's icon, as the offline style has no sprite.
 */
export const brakingPointsOverlay: Overlay<'braking-points'> = {
  sources: ['braking-points'],
  layers: [
    {
      id: 'braking-points',
      type: 'symbol',
      source: 'braking-points',
      // Every ▼ shows, however close, and none hides another layer's symbol
      layout: { 'icon-image': BRAKING_POINT_IMAGE, 'icon-overlap': 'always', 'icon-ignore-placement': true }
    }
  ],
  draw: (setOverlay) => {
    const page = inject(MapPageService);
    const errors = inject(ErrorHandler);
    const pixelRatio = Math.ceil(devicePixelRatio);
    const image = signal<HTMLImageElement | null>(null);
    brakingPointImage(inject(UiIconRegistry), pixelRatio).then(
      (loaded) => image.set(loaded),
      (error: unknown) => errors.handleError(error)
    );
    // Redrawn only when the points change, as the live lap does every second
    const points = computed(() => focusBrakingPoints(page), { equal: sameJson });
    effect(() => {
      const [map, loaded] = [page.map(), image()];
      if (!map || !loaded) return;
      if (!map.hasImage(BRAKING_POINT_IMAGE)) map.addImage(BRAKING_POINT_IMAGE, loaded, { pixelRatio });
      setOverlay(map, 'braking-points', pointsGeoJson(points()));
    });
  }
};

/**
 * The ▼ as MapLibre draws it: the map key's icon (assets/icons/braking_point.svg) in the key's colors, an fg triangle
 * outlined in the page color, rendered at the screen's pixel density so it is as sharp as the key's
 */
const brakingPointImage = async (icons: UiIconRegistry, pixelRatio: number) => {
  const svg = await icons.svg('braking_point');
  if (!svg) return null;
  const [width, height] = [BRAKING_POINT_WIDTH * pixelRatio, BRAKING_POINT_HEIGHT * pixelRatio];
  // An image takes no CSS: its size and the key's text-fg and stroke-page go on the SVG itself
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute('fill', Theme.fg);
  svg.setAttribute('stroke', Theme.page);
  const image = new Image(width, height);
  image.src = `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`;
  await image.decode();
  return image;
};
