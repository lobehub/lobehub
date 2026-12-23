import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import type { LobeChatDatabase } from '@/database/type';

import {
  authorizeTraceReads,
  readableOperations,
  traceAccessInput,
} from './traceArchive/authority';
import {
  backfillInput,
  completedInput,
  completedTraces,
  finishedTraces,
} from './traceArchive/completed';
import { traceIndex, traceStep } from './traceArchive/read';
import { loopTraceStores } from './traceArchive/storage';

const { actorId, deploymentId } = traceAccessInput.shape;
const consumer = z.enum(['context-lint', 'cache-break']);
const position = z.number().int().nonnegative();
const version = z.number().int().positive().optional();
const operation = z.string().startsWith('op_go_').max(256);

const scan = { actorId: consumer, deploymentId, purpose: consumer };
const own = ({ actorId, purpose }: { actorId: string; purpose: string }) => actorId === purpose;

export const traceRequest = z.union([
  traceAccessInput,
  z.strictObject({ ...scan, completed: completedInput }).refine(own),
  z.strictObject({ ...scan, backfill: backfillInput }).refine(own),
  z.strictObject({
    actorId,
    deploymentId,
    index: z.strictObject({
      id: operation,
      limit: z.number().int().min(1).max(100).default(50),
      offset: position.default(0),
      version,
    }),
    purpose: z.literal('index'),
  }),
  z.strictObject({
    actorId,
    deploymentId,
    purpose: z.literal('step'),
    step: z.strictObject({
      compareTo: position.optional(),
      id: operation,
      requests: z.boolean().optional(),
      stepIndex: position,
      version,
    }),
  }),
]);
type TraceRequest = z.infer<typeof traceRequest>;

const requireRecordings = () => {
  const { recordings } = loopTraceStores();
  // An empty page would let the consumer pass an hour nobody has read.
  if (!recordings)
    throw new TRPCError({
      code: 'INTERNAL_SERVER_ERROR',
      message: 'LOOP_TRACE_S3_* is not configured',
    });
  return recordings;
};

/** DC has no credentials for the bucket of recordings, so it reads them here. */
async function readFor<T>(
  db: LobeChatDatabase,
  { actorId, deploymentId, purpose }: TraceRequest,
  id: string,
  read: (operation: Parameters<typeof traceIndex>[0]) => Promise<T>,
) {
  const authorize = async () => {
    const row = (await readableOperations(db, [id], deploymentId)).get(id);
    if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'Operation not found' });
    return row;
  };
  const result = await read(await authorize());
  // A read can outlive a deletion or a grant.
  await authorize();
  console.info('loop.trace.read', { actorId, deploymentId, id, purpose });
  return result;
}

export async function resolveTraceRequest(db: LobeChatDatabase, input: TraceRequest) {
  if ('completed' in input)
    return completedTraces(db, requireRecordings(), input.deploymentId, input.completed);
  if ('backfill' in input) return finishedTraces(db, input.deploymentId, input.backfill);
  if ('index' in input) {
    const { id, ...page } = input.index;
    return readFor(db, input, id, (row) => traceIndex(row, page));
  }
  if ('step' in input) {
    const { id, ...step } = input.step;
    return readFor(db, input, id, (row) => traceStep(row, step));
  }
  return authorizeTraceReads(db, input);
}
