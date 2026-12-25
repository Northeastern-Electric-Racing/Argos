import { requestJson } from './api.utils';

describe('requestJson', () => {
  const toast = () => ({ add: vi.fn() });

  it("answers with the response's JSON", async () => {
    const t = toast();
    const body = await requestJson<number[]>(t, 'Load Failed', () => Promise.resolve(new Response('[1,2]')));
    expect(body).toEqual([1, 2]);
    expect(t.add).not.toHaveBeenCalled();
  });

  it("toasts the server's message when it refuses", async () => {
    const t = toast();
    const send = () => Promise.resolve(new Response('A saved graph needs a name', { status: 400 }));

    expect(await requestJson(t, 'Save Failed', send)).toBeNull();
    expect(t.add).toHaveBeenCalledWith({ severity: 'error', summary: 'Save Failed', detail: 'A saved graph needs a name' });
  });

  it('toasts when the server cannot be reached', async () => {
    const t = toast();

    expect(await requestJson(t, 'Save Failed', () => Promise.reject(new TypeError('Failed to fetch')))).toBeNull();
    expect(t.add).toHaveBeenCalledWith({ severity: 'error', summary: 'Save Failed', detail: 'Network error' });
  });
});
