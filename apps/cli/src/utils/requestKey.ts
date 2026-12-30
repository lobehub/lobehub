import { createHash, randomUUID } from 'node:crypto';

/**
 * The idempotency key a run's post carries when the Agent passes no `--request-key`.
 *
 * Inside a run, the key is derived from the run, the command and what it sends, so an Agent that
 * repeats the same command (because it misread the first result as a failure, say) posts once:
 * the server answers the repeat with the first post. A different message, target or run gets a
 * different key. Outside a run there is nothing stable to derive from, so each call is new.
 *
 * The key is shaped as a UUID (version 5 bits) so servers that validate the format accept it.
 */
export const defaultRequestKey = (command: string, input: Record<string, unknown>): string => {
  const operationId = process.env.LOBEHUB_OPERATION_ID;
  if (!operationId) return randomUUID();

  const sorted = Object.fromEntries(
    Object.entries(input)
      .filter(([, value]) => value !== undefined)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  const bytes = createHash('sha256')
    .update(JSON.stringify([operationId, command, sorted]))
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
