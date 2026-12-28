import { tw } from 'src/ui/recipes/tw';

/**
 * The look shared by the readouts over the map (the placing banner, the cursor readout and the map key): a small panel
 * with its contents in a row. Page-local, as no other page draws over a map. Each readout sets its own place, padding
 * and text color.
 */
export const readoutClass = tw('flex items-center gap-1.5 rounded-md bg-panel text-xs');

/**
 * The small-caps labels over a group: the track panel's TRACK and TIMING LINES, View options' COLOR BY. Spaced as the
 * laps table's header is.
 */
export const sectionLabelClass = tw('m-0 text-xs leading-[normal] font-semibold tracking-[0.04em] text-fg-muted uppercase');
