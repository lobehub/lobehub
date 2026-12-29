import { createHash } from 'node:crypto';

import type { StepSnapshot } from '../types';

/**
 * How a step of the Go engine keeps the body of one model request: field by
 * field, as text, or not at all because it held a secret.
 */
export interface RecordedRequest {
  fields?: (readonly [name: string, ref: string, kind?: 'list'])[];
  raw?: string;
  withheld?: boolean;
}

/** The body as it was sent, or why there is none. */
export type SentRequest =
  | { body: string; unavailable?: undefined }
  | { body?: undefined; unavailable: 'missing' | 'withheld' };

export interface ListNode {
  base?: string;
  refs: string[];
}

type Lookup = (ref: string) => unknown;

/** Values are named after the bytes they had when they were sent. */
const nameOf = (json: string) => createHash('sha256').update(json).digest('base64url').slice(0, 22);

export const recordedRequests = (step: StepSnapshot) =>
  Object.entries((step.loop?.requests ?? {}) as Record<string, RecordedRequest>);

/** Requests refer to values of either pool, in their own or an earlier step. */
export const requestValues = (step: StepSnapshot) => [
  ...Object.entries((step.loop?.pool ?? {}) as Record<string, unknown>),
  ...Object.entries(step.contextEngine?.pool ?? {}),
];

export const isListNode = (value: unknown): value is ListNode =>
  !!value && typeof value === 'object' && Array.isArray((value as ListNode).refs);

class Missing extends Error {}

/**
 * Puts a request together again, byte for byte. Every value is checked against
 * its name, so a body that would differ from the one that was sent is reported
 * as missing.
 *
 * @param lookup returns undefined for a value that is not there.
 */
export function restoreRequest(request: RecordedRequest, lookup: Lookup): SentRequest {
  if (request.withheld) return { unavailable: 'withheld' };
  if (typeof request.raw === 'string') return { body: request.raw };
  if (!request.fields) return { unavailable: 'missing' };

  const value = (ref: string) => {
    const found = lookup(ref);
    const json = found === undefined ? undefined : JSON.stringify(found);
    if (json === undefined || nameOf(json) !== ref) throw new Missing();
    return { found, json };
  };
  const list = (ref: string) => {
    const parts: string[] = [];
    const seen = new Set<string>();
    for (let cursor: string | undefined = ref; cursor !== undefined;) {
      const node: unknown = value(cursor).found;
      if (!isListNode(node) || seen.has(cursor)) throw new Missing();
      seen.add(cursor);
      parts.push(node.refs.map((one) => value(one).json).join(','));
      cursor = node.base;
    }
    return `[${parts.reverse().filter(Boolean).join(',')}]`;
  };

  try {
    const fields = request.fields.map(
      ([name, ref, kind]) =>
        `${JSON.stringify(name)}:${kind === 'list' ? list(ref) : value(ref).json}`,
    );
    return { body: `{${fields.join(',')}}` };
  } catch (error) {
    if (error instanceof Missing) return { unavailable: 'missing' };
    throw error;
  }
}

/** The requests of one step of a whole snapshot, by the ID of their call. */
export function sentRequests(steps: readonly StepSnapshot[], stepIndex: number) {
  const step = steps.find((one) => one.stepIndex === stepIndex);
  const pool = new Map(steps.flatMap(requestValues));
  return new Map(
    (step ? recordedRequests(step) : []).map(([llmCallId, request]) => [
      llmCallId,
      restoreRequest(request, (ref) => pool.get(ref)),
    ]),
  );
}
