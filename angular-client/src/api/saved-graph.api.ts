import { WireSnapshot } from 'src/utils/graph-snapshot.utils';
import { urls } from './urls';

export const listSavedGraphs = (): Promise<Response> => fetch(urls.listSavedGraphs());

export const getSavedGraph = (id: number): Promise<Response> => fetch(urls.getSavedGraph(id));

export const saveGraph = (name: string, graph: WireSnapshot): Promise<Response> =>
  fetch(urls.saveGraph(), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, graph })
  });
