import { RecordedGraph, ViewWindow } from 'src/utils/saved-graph.utils';
import { urls } from './urls';

export const listSavedGraphs = (): Promise<Response> => {
  return fetch(urls.listSavedGraphs());
};

/** Saved lines' points over each window, thinned by the server to `columns` pixel columns (see readView). */
export const viewSavedLines = (columns: number, windows: ViewWindow[]): Promise<Response> => {
  // A GET, which needs no CORS preflight: that would be a second round trip before each zoom's
  return fetch(
    urls.viewSavedLines(
      columns,
      windows.map(({ from, to, lineIds }) => `${from}:${to}:${lineIds.join(',')}`)
    )
  );
};

/** Has the server save recorded data itself, at full rate, so its points don't go through the browser. */
export const saveRecordedGraph = (name: string, { source, topics, span }: RecordedGraph): Promise<Response> => {
  return fetch(urls.saveRecordedGraph(), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, source, topics, ...span })
  });
};

/** Saves an exported graph's file, sent as it is rather than read here. */
export const importSavedGraph = (file: Blob): Promise<Response> => {
  return fetch(urls.importSavedGraph(), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: file
  });
};

export const deleteSavedGraph = (id: number): Promise<Response> => {
  return fetch(urls.deleteSavedGraph(id), { method: 'POST' });
};
