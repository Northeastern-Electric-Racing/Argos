import { SavedGraphFormat } from 'src/utils/saved-graph.utils';
import { urls } from './urls';

export const listSavedGraphs = (): Promise<Response> => {
  return fetch(urls.listSavedGraphs());
};

export const getSavedGraph = (id: number): Promise<Response> => {
  return fetch(urls.getSavedGraph(id));
};

export const saveGraph = (name: string, graph: SavedGraphFormat): Promise<Response> => {
  return fetch(urls.saveGraph(), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, graph })
  });
};

export const deleteSavedGraph = (id: number): Promise<Response> => {
  return fetch(urls.deleteSavedGraph(id), { method: 'POST' });
};
