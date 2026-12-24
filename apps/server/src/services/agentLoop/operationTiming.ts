import { loopBrowserTimingSchema, type LoopOperationTiming } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

import type { TracedOperation } from './traceArchive/operation';
import { traceCalls } from './traceArchive/read';

const clocks = z.object({
  claimedAtMs: z.number().int().positive().optional(),
  workerStartedAtMs: z.number().int().positive().optional(),
  waitDurationMs: z.number().int().nonnegative().optional(),
});

// Caller must resolve ownership, visitor exclusions and live topic/agent ACLs.
export async function operationTiming(
  operation: TracedOperation & {
    metadata: Record<string, unknown> | null;
    startedAt: Date | null;
    status: string;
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
      llmCalls: [],
    };
  const timing = clocks.safeParse(operation.metadata.loop).data;
  // The clocks of the turn are in the database, those of its requests only in the
  // trace. Without one they stay unknown: the times of steps are no substitute.
  const calls = await traceCalls(operation, page).catch((error) => {
    if (!(error instanceof TRPCError))
      console.error('[AgentLoop] The times of model calls cannot be read', error);
    return { llmCalls: [], nextOffset: undefined };
  });
  return {
    ...head,
    engine: 'go-v1',
    acceptedAtMs: operation.startedAt?.getTime(),
    claimedAtMs: timing?.claimedAtMs,
    workerStartedAtMs: timing?.workerStartedAtMs,
    waitMs: timing?.waitDurationMs,
    browser: loopBrowserTimingSchema.safeParse(operation.metadata.loopBrowserTiming).data,
    ...calls,
  };
}
