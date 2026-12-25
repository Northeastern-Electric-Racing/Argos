import { urls } from './urls';

/** How long to wait for scylla-server before giving up: a hung connection would otherwise wait minutes. */
const TIMEOUT_MS = 15_000;

/**
 * Saves a graph on scylla-server. The routes are spike #861's, not on develop yet.
 * @param name The name to list it under
 * @param graph The graph, in the client's saved-graph format
 * @returns The saved graph's id; rejects with an Error for the user
 */
export const saveGraph = (name: string, graph: unknown): Promise<{ id: number }> =>
  ask("couldn't save it", urls.saveGraph(), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, graph })
  });

/**
 * Fetches a graph saved on scylla-server
 * @param id The id of the saved graph
 * @returns The graph, as it was sent; rejects with an Error for the user
 */
export const getSavedGraph = (id: number): Promise<{ graph: unknown }> =>
  ask("couldn't open that graph", urls.getSavedGraph(id));

async function ask<T>(failure: string, url: string, request: RequestInit = {}): Promise<T> {
  const response = await fetch(url, { ...request, signal: AbortSignal.timeout(TIMEOUT_MS) }).catch((error: Error) => {
    throw new Error(
      error.name === 'TimeoutError' ? 'scylla-server took too long to answer.' : "Couldn't reach scylla-server."
    );
  });
  if (!response.ok) throw new Error(`scylla-server ${failure} (error ${response.status}).`);
  return response.json();
}
