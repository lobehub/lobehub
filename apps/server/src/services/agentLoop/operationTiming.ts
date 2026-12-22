import {
  loopAttemptTimingSchema,
  loopBrowserTimingSchema,
  type LoopOperationTiming,
} from '@lobechat/types';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';

import { modelRequests } from '@/database/models/agentTurn/modelRequests';
import type { LobeChatDatabase } from '@/database/type';

const clocks = z.object({
  claimedAtMs: z.number().int().positive().optional(),
  workerStartedAtMs: z.number().int().positive().optional(),
  waitDurationMs: z.number().int().nonnegative().optional(),
});

// Caller must resolve ownership, visitor exclusions and live topic/agent ACLs.
// Select timestamps only. A trace may have expired, be lagging or be disabled.
export async function operationTiming(
  db: LobeChatDatabase,
  operation: {
    id: string;
    status: string;
    startedAt: Date | null;
    completedAt: Date | null;
    metadata: Record<string, unknown> | null;
  },
  page: { limit: number; offset: number },
): Promise<LoopOperationTiming> {
  const head = {
    operationId: operation.id,
    status: operation.status,
    completedAtMs: operation.completedAt?.getTime(),
  };
  if (!operation.metadata?.loop)
    return {
      ...head,
      engine: 'legacy',
      legacyStartedAtMs: operation.startedAt?.getTime(),
      attempts: [],
    };
  const timing = clocks.safeParse(operation.metadata.loop).data;
  const a = modelRequests;
  const rows = await db
    .select({
      attemptId: a.attemptId,
      completedAt: a.completedAt,
      epoch: a.epoch,
      model: a.model,
      provider: a.provider,
      reservedAt: a.createdAt,
      iterationNo: a.iterationNo,
      status: a.status,
      timing: a.timing,
    })
    .from(a)
    .where(eq(a.turnId, operation.id))
    .orderBy(asc(a.epoch), asc(a.iterationNo), asc(a.createdAt), asc(a.attemptId))
    .offset(page.offset)
    .limit(page.limit + 1);
  return {
    ...head,
    engine: 'go-v1',
    acceptedAtMs: operation.startedAt?.getTime(),
    claimedAtMs: timing?.claimedAtMs,
    workerStartedAtMs: timing?.workerStartedAtMs,
    waitMs: timing?.waitDurationMs,
    browser: loopBrowserTimingSchema.safeParse(operation.metadata.loopBrowserTiming).data,
    attempts: rows.slice(0, page.limit).map(({ reservedAt, completedAt, timing, ...attempt }) => ({
      ...attempt,
      reservedAtMs: reservedAt.getTime(),
      completedAtMs: completedAt?.getTime(),
      timing: loopAttemptTimingSchema.safeParse(timing).data,
    })),
    nextOffset: rows.length > page.limit ? page.offset + page.limit : undefined,
  };
}
