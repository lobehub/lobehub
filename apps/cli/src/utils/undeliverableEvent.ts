import type { AgentStreamEvent } from '@lobechat/heterogeneous-agents/spawn';

import type { RequestFailure } from '../api/httpFailure';

/** Ids and discriminators: the server needs them to place the event, and they are never the problem. */
const STRUCTURAL_KEY =
  /^(id|type|chunkType|phase|snapshotMode|identifier|apiName|role|status|model|provider)$|Id$|Type$/;

/** Fields that carry the agent's output; replaced however short they are. */
const CONTENT_KEYS = new Set([
  'arguments',
  'content',
  'description',
  'message',
  'output',
  'prompt',
  'reasoning',
  'result',
  'stderr',
  'stdout',
  'text',
]);

/** Shorter strings outside {@link CONTENT_KEYS} are labels (a tool name, a state), not output. */
const MIN_REPLACED_LENGTH = 32;

const reasonOf = ({ fromEdge, status }: RequestFailure): string => {
  if (fromEdge) return `blocked at the network edge${status ? ` (HTTP ${status})` : ''}`;
  if (status) return `rejected by the server (HTTP ${status})`;
  return 'the upload failed';
};

/**
 * The same event with its output replaced by a note saying it could not be
 * delivered, for an event the server (or the edge in front of it) refuses
 * however often it is sent. Ids, types and the event's shape are kept, so the
 * server still opens and closes the tool call or message it belongs to and the
 * events behind it can follow.
 */
export const toUndeliverablePlaceholder = (
  event: AgentStreamEvent,
  failure: RequestFailure,
): AgentStreamEvent => {
  const reason = reasonOf(failure);
  const note = (original: string) =>
    `[This output could not be delivered to the server: ${reason}, ${Buffer.byteLength(original)} bytes.]`;

  const replace = (value: unknown, key?: string): unknown => {
    if (typeof value === 'string') {
      if (key && STRUCTURAL_KEY.test(key)) return value;
      // Tool arguments are parsed as JSON downstream.
      if (key === 'arguments') return JSON.stringify({ undelivered: note(value) });
      if ((key && CONTENT_KEYS.has(key)) || value.length >= MIN_REPLACED_LENGTH) return note(value);
      return value;
    }
    if (Array.isArray(value)) return value.map((item) => replace(item));
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, replace(v, k)]));
    }
    return value;
  };

  return { ...event, data: replace(event.data) };
};
