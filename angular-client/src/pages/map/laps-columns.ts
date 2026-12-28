/**
 * The laps table's columns after its box: which there are, their order, titles and widths. The table draws them and
 * reorders the optional ones, the Topics menu shows and hides those, and the sidebar starts as wide as the default ones
 * need.
 */

/** The columns after # and Time, which can be hidden and reordered, in the order they start in and Topics lists them */
export const OPTIONAL_COLUMNS = ['energy', 'delta', 'whPerKm', 'avgKw', 'socEnd', 'maxPackTemp', 'faults'] as const;
export type OptionalColumn = (typeof OPTIONAL_COLUMNS)[number];
export const isOptional = (column: string): column is OptionalColumn =>
  (OPTIONAL_COLUMNS as readonly string[]).includes(column);
/** Every column, each of which sorts the table */
export type LapColumn = 'number' | 'time' | OptionalColumn;

/** An optional column, shown or not, in a list of them all in their order: a hidden one keeps its place */
export type ColumnChoice = { id: OptionalColumn; shown: boolean };
/** Until they're changed: with # and Time, the two shown are all that fits without scrolling */
export const DEFAULT_COLUMNS: ColumnChoice[] = OPTIONAL_COLUMNS.map((id) => ({
  id,
  shown: id === 'energy' || id === 'delta'
}));
/** `columns` with `moved` in `target`'s place, and those between moved up to fill its own */
export const withMoved = (columns: ColumnChoice[], moved: OptionalColumn, target: OptionalColumn) => {
  const [from, to] = [moved, target].map((column) => columns.findIndex(({ id }) => id === column));
  const order = columns.filter((_, index) => index !== from);
  order.splice(to, 0, columns[from]);
  return order;
};

/**
 * Each column's title and width, and its name where Topics has room to say more than the title. The # fits a three-digit
 * lap and the live dot, so it never widens under Time, which is pinned over it. The rest fit their longest value
 * ("+00:00.55") or their title with a sort arrow, after a gap.
 */
export const COLUMNS: Record<LapColumn, { title: string; px: number; name?: string }> = {
  number: { title: '#', px: 42 },
  time: { title: 'Time', px: 80 },
  energy: { title: 'Energy', px: 80 },
  delta: { title: 'Δ best', px: 80 },
  whPerKm: { title: 'Wh/km', px: 78 },
  avgKw: { title: 'Avg kW', px: 82 },
  socEnd: { title: 'SoC', px: 60, name: 'SoC at end' },
  maxPackTemp: { title: 'Pack °C', px: 86, name: 'Max pack °C' },
  faults: { title: 'Faults', px: 80 }
};
/** How far into the sidebar # and Time end: its 22px margin, the box's 34px, then their own widths */
export const PINS_PX = 22 + 34 + COLUMNS.number.px + COLUMNS.time.px;
/** The margin the table keeps from the sidebar's right edge */
export const END_GAP_PX = 22;
/** How wide the sidebar has to be to show `columns` after # and Time without scrolling */
export const widthFor = (columns: readonly OptionalColumn[]) =>
  columns.reduce((width, column) => width + COLUMNS[column].px, PINS_PX + END_GAP_PX);
/** The sidebar's normal width: what the default columns need */
export const SIDEBAR_PX = widthFor(DEFAULT_COLUMNS.flatMap(({ id, shown }) => (shown ? [id] : [])));
