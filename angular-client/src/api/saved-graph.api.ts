import { SavedGraphJson } from 'src/utils/saved-graph.utils';
import { urls } from './urls';

// scylla-server's routes from #861; a server without them answers 404
export const listSavedGraphs = (): Promise<Response> => fetch(urls.listSavedGraphs());

export const getSavedGraph = (id: number): Promise<Response> => fetch(urls.getSavedGraph(id));

export const saveGraph = (name: string, graph: SavedGraphJson): Promise<Response> =>
  fetch(urls.saveGraph(), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, graph })
  });
