import { promisify } from 'node:util';
import { zstdDecompress } from 'node:zlib';

import { Code, ConnectError } from '@connectrpc/connect';
import type { StepSnapshot } from '@lobechat/agent-tracing';
import type { AgentTraceSegmentEntry } from '@lobechat/types';
import { z } from 'zod';

import type { FileS3 } from '@/server/modules/S3';
import { hostPhase, hostVolume, objectIo } from '@/server/utils/loopHostObservation';

import { contextSchema, digest } from './pool';

export { digest } from './pool';

const decompress = promisify(zstdDecompress);
const maxSegment = 8 * 1024 * 1024;
export const schema = 'loop.trace.v1';

export type TraceObjects = Pick<FileS3, 'getFileByteArray'>;

export type Step = StepSnapshot & {
  loop: { attemptId?: string; actionId?: string; iterationNo: number; schema: string };
};

const stepSchema = z.looseObject({
  completedAt: z.number().int().nonnegative(),
  contextEngine: contextSchema.optional(),
  executionTimeMs: z.number().nonnegative(),
  loop: z.looseObject({
    actionId: z.string().optional(),
    attemptId: z.string().optional(),
    iterationNo: z.number().int().positive(),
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

// Reject transport/credential envelopes even if a producer accidentally puts
// one into an extension. User-authored text is never inspected as instructions.
function checkKeys(value: unknown, depth = 0) {
  if (depth > 80) invalid();
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    if (
      /^(authorization|proxy-authorization|cookie|set-cookie|api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|private[-_]?key|grant|credential|authorizationRef)$/i.test(
        key,
      )
    )
      invalid('Credentials cannot be archived');
    checkKeys(item, depth + 1);
  }
}

function decodeStep(bytes: Uint8Array): Step {
  let value;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    invalid();
  }
  checkKeys(value);
  if (!stepSchema.safeParse(value).success) invalid();
  return value as Step;
}

export { archiveRoot } from '../traceDestination';

export class SegmentDigestError extends Error {}

export async function readSegment(objects: TraceObjects, key: string, root?: string) {
  if (root && (!key.startsWith(root) || !/^[a-f0-9]{64}\.zst$/.test(key.slice(root.length))))
    throw new Error('Invalid trace segment');
  const compressed = await objectIo(
    'trace.download',
    () => objects.getFileByteArray(key, { maxBytes: maxSegment + 65_536 }),
    (value) => value.byteLength,
  );
  hostVolume('trace.download', compressed.byteLength);
  const segment = await hostPhase('trace.decompress', () =>
    decompress(compressed, { maxOutputLength: maxSegment }),
  );
  if (!key.endsWith(`/${digest(segment)}.zst`))
    throw new SegmentDigestError('Archive digest mismatch');
  return segment;
}

export function selectStep(entry: AgentTraceSegmentEntry & { seq?: number }, data: Buffer) {
  if (
    entry.objectOffset < 0 ||
    entry.sizeBytes <= 0 ||
    entry.objectOffset + entry.sizeBytes > data.length
  )
    throw new Error('Invalid trace step bounds');
  const bytes = data.subarray(entry.objectOffset, entry.objectOffset + entry.sizeBytes);
  if (digest(bytes) !== entry.digest) throw new Error('Trace step digest mismatch');
  const step = decodeStep(bytes);
  if (entry.seq !== undefined && step.stepIndex !== entry.seq - 1)
    throw new Error('Trace step index mismatch');
  return step;
}
