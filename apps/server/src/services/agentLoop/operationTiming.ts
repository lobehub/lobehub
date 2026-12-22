import {
  loopAttemptTimingSchema,
  loopBrowserTimingSchema,
  type LoopOperationTiming,
} from '@lobechat/types';
import { z } from 'zod';

import type { LobeChatDatabase } from '@/database/type';

import { attemptPage } from './execution/modelRequests';

const clocks = z.object({
  claimedAtMs: z.number().int().positive().optional(),
  workerStartedAtMs: z.number().int().positive().optional(),
  waitDurationMs: z.number().int().nonnegative().optional(),
  tracePolicy: z.string().optional(),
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
  // The PostgreSQL lifecycle clocks survive retirement. A recorded turn
  // may still have exact attempt observations in a smaller trace index.
  const rows = await attemptPage(db, operation.id, page.offset, page.limit + 1).catch(() => []);
  let retained: Pick<LoopOperationTiming, 'attempts' | 'nextOffset'> | undefined;
  if (!rows.length && operation.completedAt && timing?.tracePolicy === 'full') {
    try {
      const { retainedTiming } = await import('./traceArchive/timing');
      retained = await retainedTiming(db, operation.id, page);
    } catch {
      // Revoked, expired, unpublished or unreachable trace. Never substitute
      // worker step timestamps for the host's request reservation clocks.
    }
  }
  return {
    ...head,
    engine: 'go-v1',
    acceptedAtMs: operation.startedAt?.getTime(),
    claimedAtMs: timing?.claimedAtMs,
    workerStartedAtMs: timing?.workerStartedAtMs,
    waitMs: timing?.waitDurationMs,
    browser: loopBrowserTimingSchema.safeParse(operation.metadata.loopBrowserTiming).data,
    attempts:
      retained?.attempts ??
      rows
        .slice(0, page.limit)
        .map(
          ({
            attemptId,
            epoch,
            model,
            provider,
            iterationNo,
            status,
            createdAt,
            completedAt,
            timing,
          }) => ({
            attemptId,
            epoch,
            model,
            provider,
            iterationNo,
            status,
            reservedAtMs: createdAt.getTime(),
            completedAtMs: completedAt?.getTime(),
            timing: loopAttemptTimingSchema.safeParse(timing).data,
          }),
        ),
    nextOffset:
      retained?.nextOffset ?? (rows.length > page.limit ? page.offset + page.limit : undefined),
  };
}
