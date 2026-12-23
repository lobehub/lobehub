import { loopAttemptTimingSchema, type LoopOperationTiming } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import { openLatest, readLatest } from './latest';
import type { TraceManifest } from './manifest';
import { isRecorded, snapshotKey, type TracedOperation, traceRoot } from './operation';
import { frozenSteps, plainStep, stepRequests } from './resolve';
import {
  type FinishedTrace,
  readSnapshot,
  snapshotIndex,
  snapshotRequests,
  snapshotStep,
} from './snapshot';
import { loopTraceStores, TraceObjectLost, type TraceStores } from './storage';

export const notRecorded = () =>
  new TRPCError({ code: 'NOT_FOUND', message: 'No trace was recorded for this operation.' });
export const notStored = () =>
  new TRPCError({ code: 'NOT_FOUND', message: 'The trace of this operation is no longer stored.' });
export const processing = () =>
  new TRPCError({
    code: 'PRECONDITION_FAILED',
    message: 'The trace is still being processed. Try again in a moment.',
  });
const unavailable = () =>
  new TRPCError({ code: 'NOT_FOUND', message: 'Trace version or step unavailable' });

interface Reader<T> {
  /**
   * @param whole is false when nothing else has the trace, so what is left of a
   * damaged recording is better than nothing.
   */
  segments: (index: TraceManifest, whole: boolean) => Promise<T>;
  snapshot: (trace: FinishedTrace) => T;
}

/**
 * Reads a trace from where it is: from the recording while the turn goes on and
 * for some time after its end, otherwise from the finished trace. The caller
 * has checked who may read it.
 */
async function read<T>(operation: TracedOperation, stores: TraceStores, reader: Reader<T>) {
  if (!isRecorded(operation)) throw notRecorded();
  const { id } = operation;
  const root = traceRoot(operation);
  const recordings = stores.recordings;
  const latest = recordings && (await readLatest(recordings, root));
  // Go names the finished trace in the database before it is there.
  const named = operation.completedAt ? operation.traceS3Key : null;
  const key = snapshotKey({ id, traceS3Key: latest?.snapshot?.key ?? named });
  const segments = async (whole: boolean) =>
    reader.segments(await openLatest(recordings!, root, id, latest!), whole);
  const unlessLost = async (attempt: () => Promise<T>) => {
    try {
      return { value: await attempt() };
    } catch (error) {
      if (!(error instanceof TraceObjectLost)) throw error;
    }
  };
  const finished = () =>
    unlessLost(async () => {
      if (!key) throw new TraceObjectLost();
      return reader.snapshot(await readSnapshot(stores.snapshots, key, id));
    });

  // A revision only covers the steps before the first gap. The finished trace
  // has those after it as well.
  const partial = latest?.state === 'incomplete' && !!latest.snapshot;
  const found =
    (latest && !partial && (await unlessLost(() => segments(true)))) ||
    (await finished()) ||
    (latest && (await unlessLost(() => segments(false))));
  if (found) return found.value;
  if (latest || !operation.completedAt) throw processing();
  throw notStored();
}

const revisionOf = async (index: TraceManifest, version?: number) => {
  if (version === undefined) return index;
  if (version > index.archive.revision) throw unavailable();
  return index.at(version);
};
const sameRevision = ({ loop }: FinishedTrace, version?: number) => {
  // A finished trace has no older revisions. Never mix two of them.
  if (version !== undefined && version !== loop.version) throw unavailable();
};
const headOf = ({ coveredSeq, revision, state }: TraceManifest['archive']) => ({
  covered: coveredSeq,
  state,
  version: revision,
});
const finishedHead = ({ loop }: FinishedTrace) => ({
  covered: loop.covered,
  state: loop.state,
  version: loop.version,
});

export async function traceIndex(
  operation: TracedOperation,
  { limit, offset, version }: { limit: number; offset: number; version?: number },
  stores = loopTraceStores(),
) {
  const page = <T extends { covered: number }>(
    head: T,
    items: ReturnType<typeof snapshotIndex>['items'],
    missing: number[],
    end: number,
    total: number,
  ) => ({
    ...head,
    ...(missing.length && { unavailableSteps: missing }),
    items,
    nextOffset: end < total ? end : undefined,
    operationId: operation.id,
  });
  return read(operation, stores, {
    segments: async (newest) => {
      const index = await revisionOf(newest, version);
      const head = headOf(index.archive);
      const end = Math.min(head.covered, offset + limit);
      const rows = await index.range(offset + 1, end);
      const there = new Set(rows.map(({ seq }) => seq));
      const missing = Array.from(
        { length: Math.max(0, end - offset) },
        (_, i) => offset + i,
      ).filter((stepIndex) => !there.has(stepIndex + 1));
      const items = rows.map(
        ({ completedAt, epoch, iterationNo, llmCallId, seq, startedAt, stepType }) => ({
          completedAt,
          epoch,
          iterationNo,
          llmCallId,
          startedAt,
          stepIndex: seq - 1,
          stepType,
        }),
      );
      return page(head, items, missing, end, head.covered);
    },
    snapshot: (trace) => {
      sameRevision(trace, version);
      const { end, items, unavailable: missing } = snapshotIndex(trace, offset, limit);
      return page(finishedHead(trace), items, missing, end, trace.loop.received ?? 0);
    },
  });
}

export async function traceStep(
  operation: TracedOperation,
  input: {
    compareTo?: number;
    /** Adds the bodies that were sent to the model in this step. */
    requests?: boolean;
    stepIndex: number;
    version?: number;
  },
  stores = loopTraceStores(),
) {
  const indices = [input.stepIndex, ...(input.compareTo === undefined ? [] : [input.compareTo])];
  return read(operation, stores, {
    segments: async (newest, whole) => {
      const index = await revisionOf(newest, input.version);
      const head = headOf(index.archive);
      if (indices.some((n) => n >= head.covered)) throw unavailable();
      const seqs = indices.map((n) => n + 1);
      const [step, comparison] = await frozenSteps(index, seqs).catch(async (error) => {
        if (whole || !(error instanceof TraceObjectLost)) throw error;
        // What the steps refer to is gone. Say so, like the finished trace does.
        const plain = await Promise.all(seqs.map((seq) => plainStep(index, seq)));
        return plain.map((one) => ({ ...one, loop: { ...one.loop, inputSource: 'missing' } }));
      });
      const requests = input.requests ? await stepRequests(index, seqs[0]) : undefined;
      return { ...head, comparison, operationId: operation.id, requests, step };
    },
    snapshot: (trace) => {
      sameRevision(trace, input.version);
      const [step, comparison] = indices.map((n) => {
        const found = snapshotStep(trace, n);
        if (!found) throw unavailable();
        return found;
      });
      const requests = input.requests ? snapshotRequests(trace, step) : undefined;
      return { ...finishedHead(trace), comparison, operationId: operation.id, requests, step };
    },
  });
}

const positive = z.number().int().positive();
// Timings must never carry the request, a provider ID or an error text.
const llmCall = z.object({
  completedAtMs: positive.optional(),
  epoch: positive,
  iterationNo: positive,
  llmCallId: z.string().min(1).max(512),
  model: z.string().min(1),
  provider: z.string().min(1),
  reservedAtMs: positive,
  status: z.enum(['dispatched', 'completed', 'failed', 'unknown']),
  timing: loopAttemptTimingSchema.optional(),
});

/** When each request of a turn was made, including retries and summaries. */
export async function traceCalls(
  operation: TracedOperation,
  { limit, offset }: { limit: number; offset: number },
  stores = loopTraceStores(),
): Promise<Pick<LoopOperationTiming, 'llmCalls' | 'nextOffset'>> {
  const known = (rows: unknown[]) =>
    rows.flatMap((row) => {
      const { data } = llmCall.safeParse(row);
      return data ? [data] : [];
    });
  return read(operation, stores, {
    segments: async (index) => {
      const { nextOffset, rows } = await index.llmCallPage(offset, limit);
      return { llmCalls: known(rows), nextOffset };
    },
    snapshot: ({ steps }) => {
      const rows = steps.flatMap(({ loop }) => (loop.llmCalls ?? []) as unknown[]);
      const end = offset + limit;
      return {
        llmCalls: known(rows.slice(offset, end)),
        nextOffset: end < rows.length ? end : undefined,
      };
    },
  });
}
