import { type FetchLike, SSEClientTransport } from '@modelcontextprotocol/client';

import { mcpSsrfSafeFetch } from './ssrf';

/** Only explicitly selected legacy endpoints use this bridge. Both the
 * opening stream and each message POST must stay on the enrolled origin. */
export function legacySse(url: URL, headers: Record<string, string>) {
  const guarded: FetchLike = async (input, init) => {
    const dest = new URL(String(input));
    if (
      dest.origin !== url.origin ||
      dest.username ||
      dest.password ||
      !['http:', 'https:'].includes(dest.protocol)
    )
      throw new Error('MCP SSE endpoint changed origin');
    const response = await mcpSsrfSafeFetch(input, { ...init, redirect: 'manual' });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {});
      throw new Error('MCP SSE redirect refused');
    }
    return response;
  };
  return new SSEClientTransport(url, {
    fetch: guarded,
    redirectPolicy: 'same-origin',
    requestInit: { headers, redirect: 'error' },
  });
}
