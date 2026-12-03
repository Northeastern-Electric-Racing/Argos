import { OverlayStyle, setOverlay } from 'src/utils/map.utils';

/**
 * Something the map page draws over the basemap: its GeoJSON sources and style layers (see `OverlayStyle`), and `draw`,
 * which keeps them up to date. drawOverlays runs `draw` in the page's injection context, so it can inject
 * MapPageService for the map and the page's state, and use effects. `draw` gets setOverlay typed to the overlay's own
 * sources, `S`, so filling a misspelt or another overlay's source fails to compile.
 */
export type Overlay<S extends string = string> = OverlayStyle<S> & { draw: (fill: typeof setOverlay<S>) => void };
