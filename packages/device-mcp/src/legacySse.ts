import { type FetchLike, SSEClientTransport } from '@modelcontextprotocol/client';

/** Device-local endpoints may use LAN addresses, but the stream cannot
 * ask the client to forward credentials to a different origin. */
export function deviceLegacySse(url: URL, headers: Record<string, string>) {
  const guarded: FetchLike = async (input, init) => {
    const dest = new URL(String(input));
    if (
      dest.origin !== url.origin ||
      dest.username ||
      dest.password ||
      !['http:', 'https:'].includes(dest.protocol)
    )
      throw new Error('Invalid device MCP endpoint');
    const response = await fetch(input, { ...init, redirect: 'manual' });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {});
      throw new Error('Device MCP redirect refused');
    }
    return response;
  };
  return new SSEClientTransport(url, {
    fetch: guarded,
    redirectPolicy: 'same-origin',
    requestInit: { headers, redirect: 'error' },
  });
}
