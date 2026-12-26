import { afterEach, describe, expect, it, vi } from 'vitest';

import { fetchEventSource } from './index';

const notFound = () =>
  new Response(JSON.stringify({ error: 'document not found' }), { status: 404 });

const failOnOpen = async (response: Response) => {
  const error: Error & { fatal?: boolean } = new Error(`SSE failed: ${response.status}`);
  error.fatal = response.status >= 400 && response.status < 500;
  throw error;
};

describe('fetchEventSource', () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };

  afterEach(() => {
    process.off('unhandledRejection', onUnhandled);
    unhandled.length = 0;
  });

  it('rejects the returned promise when onerror rethrows a fatal error, instead of leaking it', async () => {
    process.on('unhandledRejection', onUnhandled);
    const fetch = vi.fn(async () => notFound());

    const result = fetchEventSource('/webapi/document/events?documentId=docs_gone', {
      fetch,
      onerror: (error: { fatal?: boolean }) => {
        if (error.fatal) throw error;
      },
      onopen: failOnOpen,
    });

    await expect(result).rejects.toThrow('SSE failed: 404');
    // Give a leaked rejection from the inner request a chance to be reported.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(unhandled).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('resolves once onerror handles the error, without retrying', async () => {
    const fetch = vi.fn(async () => notFound());
    const onerror = vi.fn(() => 5000);

    await expect(
      fetchEventSource('/webapi/document/events?documentId=docs_gone', {
        fetch,
        onerror,
        onopen: failOnOpen,
      }),
    ).resolves.toBeUndefined();

    expect(onerror).toHaveBeenCalledWith(expect.objectContaining({ fatal: true }));
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
