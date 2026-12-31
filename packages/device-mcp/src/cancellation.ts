import type { Transport } from '@modelcontextprotocol/client';

const installed = new WeakSet<Transport>();
const MAX_FLUSH_MS = 250;

/** The SDK rejects an aborted request immediately after starting its
 * notifications/cancelled send. Closing the session at that point also
 * aborts the notification POST. Give only those sends a bounded chance
 * to finish. No retry, acknowledgement or cancellation of other calls.
 *
 * Keep the transport instance intact: the SDK identifies stdio, SSE and
 * per-request HTTP transports during negotiation. */
export function flushCancellationsOnClose(transport: Transport) {
  if (installed.has(transport)) return;
  const send = transport.send.bind(transport);
  const close = transport.close.bind(transport);
  const pending = new Set<Promise<void>>();

  transport.send = (message, options) => {
    const write = send(message, options);
    if ('method' in message && message.method === 'notifications/cancelled') {
      const flush = new Promise<void>((resolve) => {
        const release = () => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(release, MAX_FLUSH_MS);
        void write.then(release, release);
      });
      pending.add(flush);
      void flush.then(() => pending.delete(flush));
    }
    return write;
  };
  transport.close = async () => {
    if (pending.size) await Promise.all(pending);
    await close();
  };
  installed.add(transport);
}
