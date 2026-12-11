import { urls } from './urls';

/**
 * Fetches the newest firmware git info (hash + dirty flag) of every board
 * @returns A promise containing the response from the server
 */
export const getLatestGitInfo = (): Promise<Response> => {
  return fetch(urls.getLatestGitInfo());
};
