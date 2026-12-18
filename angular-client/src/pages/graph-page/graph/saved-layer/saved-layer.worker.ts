/// <reference lib="webworker" />
import { createWorkerHandler } from './saved-layer.draw';
import { ToWorker } from './saved-layer.protocol';

// The saved layer's web worker (see saved-layer.ts): it holds the saved series and draws them on the OffscreenCanvas
// under the live chart, off the main thread. A view is drawn as soon as the worker is free, not on its next
// animation frame, so it lands as close behind the live chart's redraw as it can.
const handle = createWorkerHandler(
  (message) => postMessage(message),
  (task) => setTimeout(task)
);
addEventListener('message', ({ data }: MessageEvent<ToWorker>) => handle(data));
