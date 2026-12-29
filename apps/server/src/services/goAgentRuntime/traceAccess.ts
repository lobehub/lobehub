import { isGoOperation } from '@lobechat/const/operationId';
import { TRPCError } from '@trpc/server';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

import { agentOperations as op } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { traceIndex, traceStep } from './traceArchive/read';

const deploymentId = z.string().min(1).max(512);
const position = z.number().int().nonnegative();
const version = z.number().int().positive().optional();
const id = z.string().max(256).refine(isGoOperation);

export const traceRequest = z.union([
  z.strictObject({
    deploymentId,
    index: z.strictObject({
      id,
      limit: z.number().int().min(1).max(100).default(50),
      offset: position.default(0),
      version,
    }),
  }),
  z.strictObject({
    deploymentId,
    step: z.strictObject({
      compareTo: position.optional(),
      id,
      requests: z.boolean().optional(),
      stepIndex: position,
      version,
    }),
  }),
]);

/**
 * DC has no credentials for the bucket of recordings, so it reads them here.
 * Its key opens every trace, like its access to the bucket of finished ones:
 * never serve a user with this.
 */
export async function resolveTraceRequest(
  db: LobeChatDatabase,
  input: z.infer<typeof traceRequest>,
) {
  const { id, ...options } = 'index' in input ? input.index : input.step;
  const [row] = await db
    .select({
      completedAt: op.completedAt,
      id: op.id,
      metadata: op.metadata,
      traceS3Key: op.traceS3Key,
      userId: op.userId,
      workspaceId: op.workspaceId,
    })
    .from(op)
    .where(eq(op.id, id))
    .limit(1);
  if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'Operation not found' });
  return 'stepIndex' in options ? traceStep(row, options) : traceIndex(row, options);
}
