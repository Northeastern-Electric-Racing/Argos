import { cx, tw } from './tw';

/*
 * The select trigger: ui-select's, and the map's track menu, which looks like a select but is an Aria menu (it holds
 * New track and Delete too). It sets its own font, as a button doesn't inherit one (base.css). Pages restyle it
 * through custom properties set on the element or any ancestor, instead of piercing encapsulation:
 * --ui-select-height, -radius, -bg, -color, -font-size, -font-weight and -padding-left (BMS segment rows and the
 * graph caption use them; the arrow follows -color too). Each falls back to the token the size would use. Hover lays
 * a 6% text-color tint over whatever the background is; focus and open show the neutral focus edge, 2px thick (the
 * border plus a 1px outline outside it). The rest edge is control-border, 3:1 on every surface.
 */
export const SELECT_SIZES = ['sm', 'md'] as const;
export type SelectSize = (typeof SELECT_SIZES)[number];

const triggerBase = tw(
  'group/trigger relative box-border flex w-full cursor-pointer items-center border border-solid border-control-border bg-[color:var(--ui-select-bg,var(--color-surface-3))] pr-9 font-sans [font-weight:var(--ui-select-font-weight,inherit)] text-[color:var(--ui-select-color,var(--color-fg))] transition-[border-color] duration-120 select-none hover:border-control-border-hover hover:bg-linear-to-r hover:from-fg/6 hover:to-fg/6 focus-visible:border-focus focus-visible:outline-1 focus-visible:outline-focus aria-disabled:cursor-default aria-disabled:opacity-55 aria-expanded:border-focus aria-expanded:outline-1 aria-expanded:outline-focus'
);
const triggerSizeClasses: Record<SelectSize, string> = {
  md: tw(
    'h-[var(--ui-select-height,2.25rem)] rounded-[var(--ui-select-radius,var(--radius-md))] pl-[var(--ui-select-padding-left,0.75rem)] text-[length:var(--ui-select-font-size,var(--text-base))]'
  ),
  sm: tw(
    'h-[var(--ui-select-height,1.75rem)] rounded-[var(--ui-select-radius,var(--radius-sm))] pl-[var(--ui-select-padding-left,0.5rem)] text-[length:var(--ui-select-font-size,var(--text-ctrl-sm))]'
  )
};

/** The classes for a trigger of this size. */
export function selectTriggerClass(size: SelectSize = 'md'): string {
  return cx(triggerBase, triggerSizeClasses[size]);
}

/**
 * The arrow's box: it places, turns and colors the icon. Its color follows the trigger's text color hook, so a page
 * that restyles the trigger (BMS's unlit control-off rows, where fg-muted was 2.96:1) keeps the arrow at the text's
 * contrast; muted otherwise.
 */
export const selectArrowClass = tw(
  'pointer-events-none absolute right-[0.45rem] flex text-[color:var(--ui-select-color,var(--color-fg-muted))] transition-transform duration-180 ease-out group-aria-expanded/trigger:rotate-180'
);
