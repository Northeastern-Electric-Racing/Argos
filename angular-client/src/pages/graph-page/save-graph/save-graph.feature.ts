import { saveGraph } from 'src/api/saved-graph.api';
import { appRoutes } from 'src/app/app-routes';
import { defineFeature } from 'src/services/feature-options.service';
import { downloadAsFile } from 'src/utils/file.utils';
import { embedText } from './graph-image.utils';
import { encodeGraphToFit } from './graph-link.utils';
import { SavedGraph, savedGraphToJson } from './saved-graph.utils';

/** The graph on screen: its data, and its picture for the ways that keep one. */
export interface GraphOnScreen {
  graph: () => SavedGraph;
  image: () => Promise<Blob>;
}

/** What a save did, and a link to copy by hand when there is one. */
export interface Saved {
  message: string;
  link?: string;
}

interface SaveOption {
  label: string;
  detail: string;
  /** The button's text. */
  action: string;
  /** Saves the graph; rejects with an Error for the user when it can't. */
  save: (screen: GraphOnScreen) => Promise<Saved>;
}

/**
 * The longest link made, in characters. Slack truncates a message at 40,000; this leaves room for the rest of the URL
 * and a line of text (spike #859).
 */
const MAX_LINK_LENGTH = 32_000;

const fileName = (extension: string) => `argos-graph-${new Date().toISOString().replace(/[:.]/g, '-')}.${extension}`;
const graphUrl = (fragment: string) => `${location.origin}${appRoutes.graphRoute()}#${fragment}`;

/** The four ways to save a graph (spikes #859 to #862), each of which a user can switch off. */
export const SAVE_GRAPH = defineFeature({
  id: 'save-graph',
  // File needs no server, clipboard or size limit and loses nothing, so it is the one least likely to fail
  defaultOption: 'file',
  options: {
    link: {
      label: 'Link',
      detail: 'Copies a link with the graph inside it.',
      action: 'Copy link',
      save: async ({ graph }) => {
        const fitted = encodeGraphToFit(graph(), MAX_LINK_LENGTH);
        const link = fitted.then(({ encoded }) => graphUrl(`graph=${encoded}`));
        const copied = await writeClipboard(link);
        const { maxPointsPerSeries } = await fitted;
        const thinned = maxPointsPerSeries === undefined ? '' : ` Thinned to ${maxPointsPerSeries} points a line.`;
        return copied
          ? { message: `Link copied.${thinned}` }
          : { message: `This page can't use the clipboard. Copy the link from the field.${thinned}`, link: await link };
      }
    },
    file: {
      label: 'File',
      detail: 'Downloads every point, for Open Graph.',
      action: 'Download file',
      save: async ({ graph }) => {
        const name = fileName('json');
        downloadAsFile(name, savedGraphToJson(graph()), 'application/json');
        return { message: `Saved as ${name}` };
      }
    },
    'scylla-server': {
      label: 'scylla-server',
      detail: 'Keeps the graph on the server for everyone.',
      action: 'Save to server',
      save: async ({ graph }) => {
        const shown = graph();
        const time = new Date().toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' });
        const name = `${shown.source || 'Graph'}, ${time}`;
        const { id } = await saveGraph(name, JSON.parse(savedGraphToJson(shown)));
        return { message: `Saved as "${name}". This link opens it:`, link: graphUrl(`graph-id=${id}`) };
      }
    },
    png: {
      label: 'PNG',
      detail: 'Downloads a picture with the graph inside it.',
      action: 'Download PNG',
      save: async ({ graph, image }) => {
        const name = fileName('png');
        const json = savedGraphToJson(graph());
        const picture = new Uint8Array(await (await image()).arrayBuffer());
        downloadAsFile(name, await embedText(picture, json), 'image/png');
        return { message: `Saved as ${name}` };
      }
    }
  } satisfies Record<string, SaveOption>
});

export type SaveOptionId = keyof typeof SAVE_GRAPH.options;

/**
 * Puts text on the clipboard, false where the page has none (plain HTTP, as the car's router serves Argos) or the
 * browser refuses; rejects if the text does. The text goes in as a promise, so the write starts within the click: Safari refuses a write
 * started after an await.
 */
async function writeClipboard(text: Promise<string>): Promise<boolean> {
  try {
    await navigator.clipboard.write([
      new ClipboardItem({ 'text/plain': text.then((t) => new Blob([t], { type: 'text/plain' })) })
    ]);
    return true;
  } catch {
    await text;
    return false;
  }
}
