import { isRecord } from '@lobechat/utils/object';

function object(content: string) {
  try {
    const value: unknown = JSON.parse(content);
    if (isRecord(value)) return value;
  } catch {
    // Some executors return text, including an empty successful result.
  }
}

/** Called only at receipt ingestion. Model input is already plain text, and
 * must never pass through this function again even when it looks like JSON. */
export function toolDisplay(content: string) {
  const value = object(content);
  const acknowledgement =
    value?.executed === false &&
    typeof value.actionId === 'string' &&
    (value.state === 'pending_approval' || value.status === 'pending_approval');
  const body =
    value && 'content' in value
      ? value.content
      : value && ('state' in value || 'error' in value || 'success' in value)
        ? ''
        : content;
  return {
    ack: acknowledgement ? content : undefined,
    content:
      acknowledgement || body == null ? '' : typeof body === 'string' ? body : JSON.stringify(body),
    error: value?.error ?? null,
    // A tool can have its own `status` here. The state of the call itself is in
    // the message metadata.
    state: isRecord(value?.state) ? value.state : undefined,
  };
}

/** The original acknowledgement is an opaque string. JSONB reorders object
 * keys, so reserializing an object here would invalidate a cached prefix. */
export function initialToolContent(content: string, metadata: unknown) {
  return isRecord(metadata) && typeof metadata.loopAck === 'string' ? metadata.loopAck : content;
}
