import { isDeepStrictEqual, promisify } from 'node:util';
import { zstdCompress, zstdDecompress } from 'node:zlib';

import { Code, ConnectError } from '@connectrpc/connect';
import { createSourceEvent } from '@lobechat/agent-signal/source';
import type { StepSnapshot } from '@lobechat/agent-tracing';
import type { AgentTraceSegmentEntry } from '@lobechat/types';
import { z } from 'zod';

import type { TraceBatch } from '@/server/modules/AgentLoop/proto/trace_pb';
import type { FileS3 } from '@/server/modules/S3';
import { toAgentSignalTraceEvents } from '@/server/services/agentSignal/observability/traceEvents';
import { buildSource } from '@/server/services/agentSignal/sources/buildSource';
import { hostPhase, hostVolume, objectIo } from '@/server/utils/loopHostObservation';

import { contextSchema, digest, indexContext } from './pool';

export { digest } from './pool';

const compress = promisify(zstdCompress);
const decompress = promisify(zstdDecompress);
const maxSegment = 8 * 1024 * 1024;
export const schema = 'loop.trace.v1';

export type TraceObjects = Pick<
  FileS3,
  'deleteFile' | 'getFileByteArray' | 'listFileKeys' | 'uploadBuffer' | 'uploadStream'
>;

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

export function sequence(value: bigint) {
  if (value < 0n || value > 2_147_483_647n) invalid();
  return Number(value);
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

// The worker can report only its runtime boundaries. Validate those events
// against the same source renderer used by the original engine. In particular,
// trace ingestion never dispatches a policy or accepts a worker-authored result.
function verifySources(step: Step, operationId: string, topicId?: string) {
  const events = step.events;
  if (events === undefined) return;
  if (!Array.isArray(events)) invalid();
  let count = 0;
  for (const [index, event] of events.entries()) {
    if (typeof event?.type !== 'string' || !event.type.startsWith('agent_signal.')) continue;
    if (!topicId || (index !== 0 && index !== events.length - 1)) invalid();
    const before = index === 0;
    const source = buildSource(
      createSourceEvent({
        sourceType: before ? 'runtime.before_step' : 'runtime.after_step',
        timestamp: before ? step.startedAt : step.completedAt,
        sourceId: [operationId, before ? 'before' : 'after', step.stepIndex].join(':'),
        payload: { operationId, stepIndex: step.stepIndex, topicId },
      }),
    );
    const [expected] = toAgentSignalTraceEvents({ source, actions: [], signals: [], results: [] });
    if (!isDeepStrictEqual(event, expected)) invalid();
    count++;
  }
  if (count === 1) invalid();
}

export function encodeBatch(batch: TraceBatch, tenant: string, signalTopic?: string) {
  if (
    batch.schema !== schema ||
    !batch.batchId ||
    batch.batchId.length > 192 ||
    batch.steps.length === 0 ||
    batch.steps.length > 64
  )
    invalid();
  let offset = 0;
  let previous = 0;
  const entries = batch.steps.map((item) => {
    const seq = sequence(item.seq);
    const bytes = item.payload;
    const hash = digest(bytes);
    if (
      !seq ||
      seq <= previous ||
      offset + bytes.byteLength > maxSegment ||
      hash !== Buffer.from(item.digest).toString('hex')
    )
      invalid();
    previous = seq;
    const parsed = decodeStep(bytes);
    if (
      parsed.stepIndex !== seq - 1 ||
      parsed.stepType !== item.type ||
      parsed.startedAt !== Number(item.startMs) ||
      parsed.completedAt !== Number(item.endMs) ||
      parsed.completedAt < parsed.startedAt ||
      parsed.completedAt > 8_640_000_000_000_000 ||
      parsed.loop.iterationNo !== item.iterationNo ||
      (parsed.loop.attemptId ?? '') !== item.attemptId ||
      (parsed.loop.actionId ?? '') !== item.actionId
    )
      invalid();
    verifySources(parsed, batch.operationId, signalTopic);
    let poolIndex;
    try {
      poolIndex = indexContext(parsed.contextEngine);
    } catch {
      invalid('Invalid context references');
    }
    const entry = {
      actionId: item.actionId || null,
      attemptId: item.attemptId || null,
      completedAt: new Date(parsed.completedAt),
      digest: hash,
      epoch: sequence(batch.epoch),
      objectOffset: offset,
      operationId: batch.operationId,
      poolIndex,
      iterationNo: item.iterationNo,
      seq,
      sizeBytes: bytes.byteLength,
      startedAt: new Date(parsed.startedAt),
      stepType: item.type,
    };
    offset += bytes.byteLength;
    return entry;
  });
  const bytes = Buffer.concat(
    batch.steps.map((step) => step.payload),
    offset,
  );
  const objectKey = `${archiveRoot(tenant, batch.operationId)}${digest(bytes)}.zst`;
  return { bytes, entries: entries.map((entry) => ({ ...entry, objectKey })), objectKey };
}

export const archiveRoot = (tenant: string, operationId: string) =>
  `agent-traces/v1/${digest(tenant)}/${digest(operationId)}/`;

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

export async function storeSegment(objects: TraceObjects, segment: ReturnType<typeof encodeBatch>) {
  const bytes = await hostPhase('trace.compress', () => compress(segment.bytes));
  hostVolume('trace.compressed', bytes.byteLength);
  await objectIo(
    'trace.upload',
    () =>
      objects.uploadBuffer(segment.objectKey, bytes, 'application/zstd', 'private, no-store', {
        private: true,
      }),
    () => bytes.byteLength,
  );
  // A successful PUT alone is insufficient to release the producer outbox.
  await hostPhase('trace.verify', () => readSegment(objects, segment.objectKey));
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
