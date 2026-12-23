import { redactSignedDownloads } from '@lobechat/heterogeneous-agents/protocol';
import { z } from 'zod';

import { REDACTED_SECRET, redactOutputSecrets } from '../../heterogeneousAgent/outputSecrets';
import { AgentStreamEventSchema } from '../../heterogeneousAgent/streamSchema';
import { invalid, sha256 } from '../state';
import { externalFinishReason } from './terminal';

const identity = {
  argsDigest: z.string().regex(/^[a-f0-9]{64}$/),
  deviceId: z.string().min(1).max(128),
  dispatchId: z.string().min(1).max(512),
  producerId: z.string().uuid(),
  sessionId: z.string().uuid(),
};
const sequence = z.number().int().nonnegative().max(2147483647);
const entry = z
  .object({
    sourceSeq: sequence.positive(),
    eventKey: z.string().uuid(),
    event: AgentStreamEventSchema.extend({ stepIndex: sequence.max(2147483646) }),
  })
  .strict();
export const externalInput = z.discriminatedUnion('mode', [
  z.strictObject({
    ...identity,
    mode: z.literal('claim'),
    /** The device runs with the login this claim returns, or not at all. */
    acceptsLogin: z.boolean().optional(),
  }),
  z.object({ ...identity, mode: z.literal('probe') }).strict(),
  z.strictObject({
    ...identity,
    mode: z.literal('steer'),
    acceptsControl: z.boolean().optional(),
    acceptsImageAttachments: z.boolean().optional(),
    acceptsImages: z.boolean().optional(),
    holdSteer: z.boolean().optional(),
  }),
  z.strictObject({
    ...identity,
    mode: z.literal('returnSteer'),
    messageId: z.string().min(1).max(128),
  }),
  z.strictObject({
    ...identity,
    mode: z.literal('steerControl'),
    controlId: z.string().uuid(),
    report: z.discriminatedUnion('status', [
      z.object({ status: z.literal('unsupported') }),
      z.object({ status: z.literal('error'), error: z.string().max(4000) }),
      z.object({ status: z.literal('ok'), data: z.object({ cancelled: z.boolean() }).optional() }),
    ]),
  }),
  z
    .object({ ...identity, mode: z.literal('batch'), events: z.array(entry).min(1).max(128) })
    .strict(),
  z
    .object({
      ...identity,
      mode: z.literal('finish'),
      sourceSeq: sequence,
      finishReason: externalFinishReason,
    })
    .strict(),
]);

export type ExternalInput = z.infer<typeof externalInput>;
const sensitive =
  /^(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|password|secret|private[_-]?key|api[_-]?key|(?:access|refresh|auth|session|id)?[_-]?token)$/i;
const inText =
  /(?:\bBearer\s+|\b(?:api[_-]?key|password|secret|(?:access|refresh|auth|session|id)?[_-]?token)["']?\s*[:=]\s*["']?)[^\s"',;}]+|\b(?:sk-(?:proj-)?|gh[pousr]_)[\w-]{16,}/gi;
/** Chunks can split a credential. Recheck the composed text at each write
 * boundary, including on a cold reducer resumed from the previous batch. */
export function scrubText(text: string) {
  return redactOutputSecrets([redactSignedDownloads(text, REDACTED_SECRET)]).events[0].replaceAll(
    inText,
    REDACTED_SECRET,
  );
}
function sanitize(value: unknown, depth = 0): unknown {
  if (depth > 32) invalid();
  if (typeof value === 'string')
    return redactSignedDownloads(value, REDACTED_SECRET).replaceAll(inText, REDACTED_SECRET);
  if (Array.isArray(value)) return value.map((item) => sanitize(item, depth + 1));
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) invalid();
      if (key === 'result_msg_id' || key === 'resultMessageId') continue;
      if (key === 'arguments' && typeof item === 'string') {
        let parsed: unknown;
        try {
          parsed = JSON.parse(item);
        } catch {
          result[key] = scrubText(item);
          continue;
        }
        result[key] = JSON.stringify(sanitize(parsed, depth + 1));
      } else result[key] = sensitive.test(key) ? REDACTED_SECRET : sanitize(item, depth + 1);
    }
    return result;
  }
  return value;
}

/** Deduplication uses a digest of the original input, never its body. Only
 * content with control and credential fields removed reaches the reducer. */
export function prepareEvents(turnId: string, input: Extract<ExternalInput, { mode: 'batch' }>) {
  const output = [];
  let previous = 0,
    bytes = 0;
  for (const { sourceSeq, eventKey, event } of input.events) {
    if (
      event.operationId !== turnId ||
      !event.data ||
      typeof event.data !== 'object' ||
      Array.isArray(event.data) ||
      (previous && sourceSeq !== previous + 1)
    )
      invalid();
    previous = sourceSeq;
    const raw = JSON.stringify(event);
    const size = Buffer.byteLength(raw);
    bytes += size;
    if (bytes > 512 * 1024) invalid();
    const data = sanitize(event.data) as Record<string, unknown>;
    if (
      data.sessionId !== undefined &&
      (typeof data.sessionId !== 'string' || !/^[-.\w]{1,128}$/.test(data.sessionId))
    )
      invalid();
    const {
      events: [safe],
    } = redactOutputSecrets([{ ...event, data }]);
    output.push({ event: safe, sourceSeq, eventKey, size, digest: sha256(raw) });
  }
  return output;
}
export type PreparedEvent = ReturnType<typeof prepareEvents>[number];
