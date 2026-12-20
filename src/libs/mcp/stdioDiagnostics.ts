import { Readable } from 'node:stream';

import type { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const MAX_BYTES = 8192;
const credentialName = /auth|cookie|credential|key|pass(word|phrase)?|secret|token/i;

/** Listen before connect so even an immediately failing command is observable.
 * The SDK returns its pipe before starting the child. Never spawn a second one. */
export function captureStdioDiagnostics(
  transport: StdioClientTransport,
  env?: Record<string, string>,
) {
  const stream = transport.stderr;
  if (!(stream instanceof Readable)) return;

  let tail = Buffer.alloc(0);
  let clipped = false;
  const collect = (chunk: Buffer) => {
    if (tail.length + chunk.length > MAX_BYTES) clipped = true;
    tail = Buffer.concat([tail, chunk.subarray(-MAX_BYTES)]).subarray(-MAX_BYTES);
  };
  stream.on('data', collect);

  return {
    read() {
      // Discard a partial first line before redacting values split over chunks.
      const start = clipped ? tail.indexOf(10) + 1 : 0;
      if (clipped && !start) return;
      let text = tail.toString('utf8', start).trim();
      for (const [name, value] of Object.entries(env ?? {})) {
        if (value && credentialName.test(name)) text = text.replaceAll(value, '[redacted]');
      }
      return text && Buffer.byteLength(text) <= MAX_BYTES ? text : undefined;
    },
    release() {
      stream.off('data', collect);
      // Drain a chatty long-lived server without retaining its runtime output.
      stream.resume();
    },
  };
}
