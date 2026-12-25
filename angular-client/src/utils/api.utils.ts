import { BehaviorSubject } from 'rxjs';
import { ToastService } from 'src/ui/toast/toast.service';

/**
 * The response from a query
 * @param isLoading Whether the query is loading or not
 * @param data The data returned from the query
 * @param isError Whether an error has occurred or not
 * @param error The error that has occurred
 */
export type QueryResponse<T> = {
  isLoading: BehaviorSubject<boolean>;
  data: BehaviorSubject<T | null>;
  isError: BehaviorSubject<boolean>;
  error: BehaviorSubject<Error | null>;
};

/**
 * Sends a request to scylla-server
 * @param toast Where to tell the user why it failed
 * @param summary The failure toast's title
 * @param send Sends the request
 * @returns The response's JSON, or null after the failure toast
 */
export const requestJson = async <T>(
  toast: Pick<ToastService, 'add'>,
  summary: string,
  send: () => Promise<Response>
): Promise<T | null> => {
  try {
    const response = await send();
    if (response.ok) return await response.json();
    toast.add({ severity: 'error', summary, detail: await response.text() });
  } catch {
    toast.add({ severity: 'error', summary, detail: 'Network error' });
  }
  return null;
};
