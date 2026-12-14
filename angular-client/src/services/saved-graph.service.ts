import { Injectable } from '@angular/core';
import { GraphSnapshot } from 'src/utils/graph-link.utils';

/** A graph kept in local storage: its link's payload, still compressed, so a long Run takes kilobytes, not megabytes. */
export interface SavedGraph {
  title: string;
  savedAt: number;
  encoded: string;
}

const STORAGE_KEY = 'argos.savedGraphs';
/** The most graphs kept; opening one more drops the oldest. */
export const MAX_SAVED_GRAPHS = 20;

/**
 * Keeps graphs opened from links in local storage, so they stay after the link is closed.
 */
@Injectable({ providedIn: 'root' })
export class SavedGraphService {
  /** The graphs kept, oldest first. */
  list = (): SavedGraph[] => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
      return Array.isArray(saved) ? saved.filter(isSavedGraph) : [];
    } catch {
      return [];
    }
  };

  /**
   * Keeps a graph; one already kept isn't added again. Drops the oldest past MAX_SAVED_GRAPHS, and while local
   * storage is full. Throws if the graph doesn't fit even alone.
   */
  save = (snapshot: GraphSnapshot, encoded: string): void => {
    const saved = this.list();
    if (saved.some((graph) => graph.title === snapshot.title && graph.savedAt === snapshot.savedAt)) return;
    const graphs = [...saved, { title: snapshot.title, savedAt: snapshot.savedAt, encoded }].slice(-MAX_SAVED_GRAPHS);
    for (;;) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(graphs));
        return;
      } catch (error) {
        if (graphs.length === 1) throw error;
        graphs.shift();
      }
    }
  };
}

// Guards against malformed localStorage data
function isSavedGraph(value: unknown): value is SavedGraph {
  if (typeof value !== 'object' || value === null) return false;
  const { title, savedAt, encoded } = value as Record<string, unknown>;
  return typeof title === 'string' && Number.isFinite(savedAt) && typeof encoded === 'string';
}
