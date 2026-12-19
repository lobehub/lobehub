import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { zstdCompress, zstdDecompress } from 'node:zlib';

import { Code, ConnectError } from '@connectrpc/connect';
import type { StepSnapshot } from '@lobechat/agent-tracing';
import type { AgentTraceSegmentEntry } from '@lobechat/types';
import { z } from 'zod';

import type { TraceBatch } from '@/server/modules/AgentLoop/proto/trace_pb';
import type { FileS3 } from '@/server/modules/S3';

const compress = promisify(zstdCompress);
const decompress = promisify(zstdDecompress);
const maxSegment = 8 * 1024 * 1024;
export const schema = 'loop.trace.v1';
export const digest = (bytes: Uint8Array | string) =>
  createHash('sha256').update(bytes).digest('hex');

export type TraceObjects = Pick<
  FileS3,
  'deleteFile' | 'getFileByteArray' | 'uploadBuffer' | 'uploadStream'
>;

export type Step = StepSnapshot & {
  loop: { attemptId?: string; actionId?: string; runNo: number; schema: string };
};

const stepSchema = z.looseObject({
  completedAt: z.number().int().nonnegative(),
  executionTimeMs: z.number().nonnegative(),
  loop: z.looseObject({
    actionId: z.string().optional(),
    attemptId: z.string().optional(),
    runNo: z.number().int().positive(),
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

export function encodeBatch(batch: TraceBatch, tenant: string) {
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
      parsed.loop.runNo !== item.runNo ||
      (parsed.loop.attemptId ?? '') !== item.attemptId ||
      (parsed.loop.actionId ?? '') !== item.actionId
    )
      invalid();
    const entry = {
      actionId: item.actionId || null,
      attemptId: item.attemptId || null,
      completedAt: new Date(parsed.completedAt),
      digest: hash,
      epoch: sequence(batch.epoch),
      objectOffset: offset,
      operationId: batch.operationId,
      runNo: item.runNo,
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
  const objectKey = `agent-traces/v1/${digest(tenant)}/${digest(batch.operationId)}/${digest(bytes)}.zst`;
  return { bytes, entries: entries.map((entry) => ({ ...entry, objectKey })), objectKey };
}

export async function readSegment(objects: TraceObjects, key: string) {
  const compressed = await objects.getFileByteArray(key, { maxBytes: maxSegment + 65_536 });
  const segment = await decompress(compressed, { maxOutputLength: maxSegment });
  if (!key.endsWith(`/${digest(segment)}.zst`)) throw new Error('Archive digest mismatch');
  return segment;
}

export async function storeSegment(objects: TraceObjects, segment: ReturnType<typeof encodeBatch>) {
  const bytes = await compress(segment.bytes);
  await objects.uploadBuffer(segment.objectKey, bytes, 'application/zstd', 'private, no-store', {
    private: true,
  });
  // A successful PUT alone is insufficient to release the producer outbox.
  await readSegment(objects, segment.objectKey);
}

export function selectStep(entry: AgentTraceSegmentEntry, data: Buffer) {
  const bytes = data.subarray(entry.objectOffset, entry.objectOffset + entry.sizeBytes);
  if (digest(bytes) !== entry.digest) throw new Error('Trace step digest mismatch');
  return decodeStep(bytes);
}
