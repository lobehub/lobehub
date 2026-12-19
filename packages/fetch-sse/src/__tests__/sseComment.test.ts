// @vitest-environment node
import { expect, it, vi } from 'vitest';

import { fetchSSE } from '../fetchSSE';

it.each(['', ': keep-alive\n\n', '\n', 'id: 42\n\n', 'data:\n\n'])(
  'accepts valid SSE prefix %j',
  async (prefix) => {
    const onErrorHandle = vi.fn();
    const onFinish = vi.fn();
    await fetchSSE('https://example.invalid', {
      fetcher: async () =>
        new Response(prefix + 'event: text\ndata: "hello"\n\n', {
          headers: { 'content-type': 'text/event-stream' },
        }),
      onErrorHandle,
      onFinish,
      responseAnimation: 'none',
    });
    expect(onFinish.mock.calls[0]?.[0]).toBe('hello');
    expect(onErrorHandle.mock.calls).toEqual([]);
  },
);
