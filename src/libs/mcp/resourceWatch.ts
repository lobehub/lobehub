import type { Client } from '@modelcontextprotocol/client';

type End = 'aborted' | 'expired' | 'disconnected';
type Change = 'changed' | 'catalog_changed';

/** One authorized watch owns one connection. The deadline also covers
 * a server that opens the stream but never acknowledges the subscription. */
export async function watchResource(
  client: Client,
  uri: string,
  timeoutMs: number,
  signal: AbortSignal,
) {
  if (signal.aborted) return 'aborted';
  const opening = new AbortController();
  const end = Promise.withResolvers<End>();
  const update = Promise.withResolvers<Change>();
  const cancel = () => end.resolve('aborted');
  const previous = client.onclose;
  const modern = client.getProtocolEra() === 'modern';
  let acknowledged = false;

  client.onclose = () => {
    end.resolve('disconnected');
    previous?.();
  };
  // A legacy server may deliver both its reply and the first update in one
  // SSE chunk. Buffer that update but never publish it before a successful ACK.
  client.setNotificationHandler('notifications/resources/updated', ({ params }) => {
    if ((!modern || acknowledged) && params.uri === uri) update.resolve('changed');
  });
  client.setNotificationHandler('notifications/resources/list_changed', () => {
    if (!modern || acknowledged) update.resolve('catalog_changed');
  });

  const timer = setTimeout(() => end.resolve('expired'), timeoutMs);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    if (modern) {
      const pending = client.listen({ resourceSubscriptions: [uri] }, { signal: opening.signal });
      const subscription = await Promise.race([pending, end.promise]);
      if (typeof subscription === 'string') {
        // Some transports ignore abort and hand us a live stream later.
        void pending.then((late) => late.close()).catch(() => {});
        return subscription;
      }
      try {
        if (!subscription.honoredFilter.resourceSubscriptions?.includes(uri))
          throw new Error('MCP subscription is outside the allowed scope');
        acknowledged = true;
        return await Promise.race([
          end.promise,
          update.promise,
          subscription.closed.then(() => 'disconnected' as const),
        ]);
      } finally {
        await Promise.race([subscription.close(), end.promise]);
      }
    }

    const pending = client.subscribeResource({ uri }, { signal: opening.signal });
    const subscription = await Promise.race([pending, end.promise]);
    if (typeof subscription === 'string') return subscription;
    try {
      return await Promise.race([update.promise, end.promise]);
    } finally {
      await client.unsubscribeResource({ uri }, { timeout: 1000 }).catch(() => {});
    }
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
    client.removeNotificationHandler('notifications/resources/updated');
    client.removeNotificationHandler('notifications/resources/list_changed');
    client.onclose = previous;
    opening.abort();
  }
}
