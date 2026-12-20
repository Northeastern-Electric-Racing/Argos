import { MEASURES } from './color-by';
import { ColumnChoice, DEFAULT_COLUMNS, SIDEBAR_PX, isOptional } from './laps-columns';
import { ColorBy } from './map-page.service';

/**
 * How an engineer set up the map page, kept in this browser so it opens that way next time. The ticked laps and the sort
 * aren't kept: they're about one run's laps.
 */
export interface SavedView {
  trackId: number | null;
  columns: ColumnChoice[];
  sidebarPx: number;
  colorBy: ColorBy;
}

const STORAGE_KEY = 'argos.mapView';

/** The saved view. What's missing, or what this version of the page can't read, is as on a first visit */
export const loadView = (): SavedView => {
  const { trackId, columns, sidebarPx, colorBy } = read();
  return {
    // Not checked against the tracks, which come later: with a track deleted since, the page shows none selected
    trackId: typeof trackId === 'number' ? trackId : null,
    columns: withEveryColumn(columns),
    sidebarPx: typeof sidebarPx === 'number' ? Math.max(sidebarPx, SIDEBAR_PX) : SIDEBAR_PX,
    colorBy: isColorBy(colorBy) ? colorBy : 'speed'
  };
};

export const saveView = (view: SavedView) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(view));
  } catch (error) {
    // The page works without it, as when the browser blocks storage
    console.warn('Map page: localStorage write failed', error);
  }
};

const read = (): Partial<Record<keyof SavedView, unknown>> => {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') ?? {};
  } catch {
    return {};
  }
};

// Drops a column the page no longer has, and adds one it has gained since at the end, hidden unless it's shown by default
const withEveryColumn = (saved: unknown) => {
  const kept = Array.isArray(saved) ? saved.filter(isColumnChoice) : [];
  return [...kept, ...DEFAULT_COLUMNS.filter(({ id }) => !kept.some((column) => column.id === id))];
};

const isColumnChoice = (value: unknown): value is ColumnChoice => {
  const { id, shown } = (value ?? {}) as Record<string, unknown>;
  return typeof id === 'string' && isOptional(id) && typeof shown === 'boolean';
};

const isColorBy = (value: unknown): value is ColorBy => value === 'off' || Object.keys(MEASURES).includes(String(value));
