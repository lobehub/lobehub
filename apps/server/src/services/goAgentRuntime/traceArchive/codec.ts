import { promisify } from 'node:util';
import { zstdDecompress } from 'node:zlib';

import { Code, ConnectError } from '@connectrpc/connect';
import type { StepSnapshot } from '@lobechat/agent-tracing';
import { z } from 'zod';

import { hostPhase, hostVolume, objectIo } from '@/server/utils/agentRuntimeHostObservation';

import { contextSchema, digest, type SegmentSlice } from './pool';
import { readObject, TraceObjectLost, type TraceObjects } from './storage';

export { digest } from './pool';

const decompress = promisify(zstdDecompress);
// A single step can be a segment of its own, and Go limits only what it uploads.
const maxCompressed = 80 * 1024 * 1024;
const maxSegment = 512 * 1024 * 1024;
export const schema = 'turn.trace.v1';

export type Step = StepSnapshot & {
  turn: Record<string, unknown> & {
    iterationNo: number;
    llmCallId?: string;
    schema?: string;
  };
};

const stepSchema = z.looseObject({
  completedAt: z.number().int().nonnegative(),
  contextEngine: contextSchema.optional(),
  executionTimeMs: z.number().nonnegative(),
  turn: z.looseObject({
    iterationNo: z.number().int().positive(),
    llmCallId: z.string().optional(),
    schema: z.literal(schema),
  }),
  messagesBaseline: z.array(z.unknown()).optional(),
  messagesDelta: z.array(z.unknown()).optional(),
  startedAt: z.number().int().nonnegative(),
  stepIndex: z.number().int().nonnegative(),
  stepType: z.enum(['call_llm', 'call_tool']),
  totalCost: z.number().nonnegative(),
  totalTokens: z.number().int().nonnegative(),
});

export function invalid(message = 'Invalid diagnostic record'): never {
  throw new ConnectError(message, Code.InvalidArgument);
}

const secrets = new Set([
  'accesstoken',
  'apikey',
  'authorization',
  'authorizationref',
  'clientsecret',
  'cookie',
  'credential',
  'grant',
  'privatekey',
  'proxyauthorization',
  'refreshtoken',
  'setcookie',
]);
const isSecret = (name: string) =>
  name.length >= 5 && name.length <= 20 && secrets.has(name.toLowerCase().replaceAll(/[-_]/g, ''));
const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
// Go allows 80 levels in each value, which lies a few levels deep in its step.
const maxDepth = 90;

/**
 * Go leaves fields out whose names promise a secret. This refuses what slipped
 * through. Text that mentions a secret is only text.
 *
 * @param declares whether the names of this object may be like that when their
 * values are objects: the parameters of a tool are described by a schema.
 */
function checkKeys(value: unknown, declares = false, depth = 0) {
  if (depth > maxDepth) invalid();
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) checkKeys(item, false, depth + 1);
    return;
  }
  for (const [key, item] of Object.entries(value)) {
    if (isSecret(key) && !(declares && isObject(item))) invalid('Credentials cannot be archived');
    checkKeys(item, key === 'properties', depth + 1);
  }
}

function checkStep({ contextEngine, turn, ...step }: Record<string, any>) {
  checkKeys(step);
  // A value of a pool can be the content of any field, also of `properties`.
  for (const one of [contextEngine, turn]) {
    if (!isObject(one)) continue;
    const { pool, ...rest } = one;
    checkKeys(rest);
    if (isObject(pool)) for (const item of Object.values(pool)) checkKeys(item, true);
  }
}

function decodeStep(bytes: Uint8Array): Step {
  let value;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    invalid();
  }
  if (!stepSchema.safeParse(value).success) invalid();
  checkStep(value);
  return value as Step;
}

const damaged = (error: unknown) => {
  const code = String((error as NodeJS.ErrnoException).code ?? '');
  return (
    code === 'Z_BUF_ERROR' || code === 'ERR_BUFFER_TOO_LARGE' || code.startsWith('ZSTD_error_')
  );
};

/** Reads a compressed object that is named after its content. */
export async function readVerified(
  objects: TraceObjects,
  key: string,
  hash: string,
  limit = { compressed: maxCompressed, raw: maxSegment },
) {
  const compressed = await objectIo(
    'trace.download',
    () => readObject(objects, key, limit.compressed),
    (value) => value?.byteLength ?? 0,
  );
  if (!compressed) throw new TraceObjectLost();
  hostVolume('trace.download', compressed.byteLength);
  const bytes = await hostPhase('trace.decompress', () =>
    decompress(compressed, { maxOutputLength: limit.raw }),
  ).catch((error) => {
    throw damaged(error) ? new TraceObjectLost() : error;
  });
  if (digest(bytes) !== hash) throw new TraceObjectLost();
  return bytes;
}

const segmentName = /^([a-f0-9]{64})\.zst$/;

export async function readSegment(objects: TraceObjects, key: string, root: string) {
  const hash = key.startsWith(root) && segmentName.exec(key.slice(root.length))?.[1];
  if (!hash) throw new Error('Invalid trace segment');
  return readVerified(objects, key, hash);
}

/** Whether the step asked for a reply. A step that only asked for a summary did not. */
const askedForReply = ({ turn }: Step) =>
  ((turn.llmCalls ?? []) as { strategy?: string }[]).some(({ strategy }) => !strategy);

export function parseStep(bytes: Uint8Array) {
  const step = decodeStep(bytes);
  // Readers expect a request in every model step with this schema. Go removes it
  // from steps without one when it writes the snapshot, but segments never change.
  if (
    step.stepType === 'call_llm' &&
    !step.contextEngine &&
    !step.turn.inputSource &&
    !askedForReply(step)
  )
    delete step.turn.schema;
  return step;
}

export function selectStep(entry: SegmentSlice & { seq: number }, data: Buffer) {
  if (
    entry.objectOffset < 0 ||
    entry.sizeBytes <= 0 ||
    entry.objectOffset + entry.sizeBytes > data.length
  )
    throw new TraceObjectLost();
  const bytes = data.subarray(entry.objectOffset, entry.objectOffset + entry.sizeBytes);
  if (digest(bytes) !== entry.digest) throw new TraceObjectLost();
  const step = parseStep(bytes);
  if (step.stepIndex !== entry.seq - 1) throw new TraceObjectLost();
  return step;
}
