import { setOverlay } from 'src/utils/map.utils';
import { brakingPointsOverlay } from './braking-points.layer';
import { carOverlay } from './car.layer';
import { lapLinesOverlay } from './lap-lines.layer';
import { Overlay } from './overlay';
import { timingLinesOverlay } from './timing-lines.layer';
import { traceOverlay } from './trace.layer';

/**
 * What the map draws over the basemap, bottom to top. Something new to draw gets its own `<name>.layer.ts` here,
 * exporting an Overlay, and an entry in this list where it belongs in the stack. HTML markers (the timing lines' ends,
 * the ghost's label, the fault pins) draw above every style layer, wherever they're listed, so anything that must stay
 * under the car is a style layer. The fault pins are a component instead (`fault-pins/`), as they open a popover.
 */
export const OVERLAYS: Overlay[] = [traceOverlay, lapLinesOverlay, brakingPointsOverlay, timingLinesOverlay, carOverlay];

/** Starts keeping each overlay drawn; MapComponent's constructor calls it, in the page's injection context */
export const drawOverlays = () => OVERLAYS.forEach((overlay) => overlay.draw(setOverlay));
