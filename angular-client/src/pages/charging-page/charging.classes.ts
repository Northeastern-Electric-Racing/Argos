import { tileGridClass } from 'src/ui/recipes/grid';
import { cx, tw } from 'src/ui/recipes/tw';

/**
 * The charging page's desktop layout: the tile grid recipe with 814's 1.2rem rows for its 30 rows: the 12-row
 * status band, then three 6-row graph cards (1.5rem rows would make every card 20% taller).
 */
export const chargingGridClass = tileGridClass({ rows: 'sm' });

/**
 * A fault row: an active Fault takes the orange fill (two shades under 814's #d4760b, as dark as white text
 * needs) with white text (5.06:1); an expired one is dimmed to a faint orange tint with the label grey. Both
 * pairs pass AA, and rows read as active or expired by the fill's lightness, not its hue.
 */
export const faultRowClasses = {
  active: tw('w-full rounded-xs bg-fault text-on-fault'),
  expired: tw('w-full rounded-xs bg-fault/10 text-fg-label')
} as const;

/** A status card's light: an outlined ring while off, filled with the state's colour (3:1 on the card) while on. */
const lightBase = tw('h-10 w-10 rounded-full border-3 border-solid');
export const statusLightClasses = {
  off: cx(lightBase, tw('border-fg')),
  active: cx(lightBase, tw('border-success bg-success')),
  faulted: cx(lightBase, tw('border-accent bg-accent')),
  charging: cx(lightBase, tw('border-warn bg-warn')),
  balancing: cx(lightBase, tw('border-info bg-info'))
} as const;
