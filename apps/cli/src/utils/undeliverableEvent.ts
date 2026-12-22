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

/**
 * Statuses that say nothing about the content: the server or the edge was
 * unavailable or busy, and the same event may go through a moment later.
 */
const TRANSIENT_STATUSES = new Set([408, 425, 429, 502, 503, 504]);

/**
 * Whether a failure is a refusal of what was sent, so replacing the content
 * can help. A network error, a timeout or an unavailable server is not: the
 * event stays queued and is retried as is, and the stall timeout bounds the
 * wait. An edge's own 5xx page (Cloudflare 52x) is an origin outage, not a
 * block.
 */
export const isContentRefusal = ({ fromEdge, status }: RequestFailure): boolean =>
  status !== undefined && !TRANSIENT_STATUSES.has(status) && !(fromEdge && status >= 500);

const reasonOf = ({ fromEdge, status }: RequestFailure): string => {
  if (fromEdge) return `blocked at the network edge${status ? ` (HTTP ${status})` : ''}`;
  if (status) return `rejected by the server (HTTP ${status})`;
  return 'the upload failed';
};

/** A text or reasoning snapshot: the server places it by length (`snapshotOffset`). */
const isSnapshotChunk = (event: AgentStreamEvent): boolean =>
  event.type === 'stream_chunk' && typeof event.data?.snapshotMode === 'string';

/**
 * `note` at exactly `length` UTF-16 code units. A snapshot's replacement must
 * keep its length: the producer's later splices start at offsets counted on
 * the original text, and a shorter note would leave a gap the server answers
 * with a whole-snapshot resync, which carries the refused text again.
 */
const fitToLength = (note: string, length: number): string => {
  if (note.length <= length) return note.padEnd(length);
  const short = '[undelivered]';
  return short.length <= length ? short.padEnd(length) : '·'.repeat(length);
};

/**
 * The same event with its output replaced by a note saying it could not be
 * delivered, for an event the server (or the edge in front of it) refuses
 * however often it is sent. Ids, types and the event's shape are kept, so the
 * server still opens and closes the tool call or message it belongs to and the
 * events behind it can follow. A text or reasoning snapshot keeps its length.
 */
export const toUndeliverablePlaceholder = (
  event: AgentStreamEvent,
  failure: RequestFailure,
): AgentStreamEvent => {
  const reason = reasonOf(failure);
  const note = (original: string) =>
    `[This output could not be delivered to the server: ${reason}, ${Buffer.byteLength(original)} bytes.]`;

  if (isSnapshotChunk(event)) {
    const data = { ...event.data };
    for (const key of ['content', 'reasoning'] as const) {
      if (typeof data[key] === 'string') data[key] = fitToLength(note(data[key]), data[key].length);
    }
    return { ...event, data };
  }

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
