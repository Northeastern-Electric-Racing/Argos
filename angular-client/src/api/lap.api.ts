import { urls } from './urls';

export const getLap = (runId: number, startMs: number, endMs: number): Promise<Response> => {
  return fetch(urls.getLap(runId, startMs, endMs));
};
