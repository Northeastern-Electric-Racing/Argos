import { getSavedGraph } from 'src/api/saved-graph.api';
import { readText } from './graph-image.utils';
import { decodeGraph } from './graph-link.utils';
import { parseSavedGraph, SavedGraph } from './saved-graph.utils';

// These open a saved graph whichever ways to save are switched on: switching one off hides it, not graphs already
// saved that way. Each rejects with an Error for the user when it can't.

/** Opens a file saved as File or PNG. */
export async function openGraphFile(file: File): Promise<SavedGraph> {
  if (!file.name.toLowerCase().endsWith('.png')) return parseSavedGraph(await file.text());
  const text = await readText(new Uint8Array(await file.arrayBuffer()));
  if (text === undefined) throw new Error('This picture has no graph in it.');
  return parseSavedGraph(text);
}

/** Opens a link's fragment: the graph itself, or the id of one on scylla-server. Undefined if it is neither. */
export function openGraphLink(fragment: string | null): Promise<SavedGraph> | undefined {
  const [, key, value] = /^(graph|graph-id)=(.+)$/.exec(fragment ?? '') ?? [];
  if (key === 'graph') return decodeGraph(value);
  if (key === 'graph-id') return getSavedGraph(Number(value)).then(({ graph }) => parseSavedGraph(JSON.stringify(graph)));
  return undefined;
}
