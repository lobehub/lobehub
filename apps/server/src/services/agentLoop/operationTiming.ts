import { loopBrowserTimingSchema, type LoopOperationTiming } from '@lobechat/types';
import { TRPCError } from '@trpc/server';

import { loopLog } from '@/server/utils/agentLoopLog';

import type { TracedOperation } from './traceArchive/operation';
import { traceCalls } from './traceArchive/read';

// Caller must resolve ownership, visitor exclusions and live topic/agent ACLs.
export async function operationTiming(
  operation: TracedOperation & {
    /** How long the turn waited for its user, stored at its end. */
    humanWaitingTimeMs: number | null;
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
  // The clocks of the turn are in the database, those of its requests only in the
  // trace. Without one they stay unknown: the times of steps are no substitute.
  const calls = await traceCalls(operation, page).catch((error) => {
    if (!(error instanceof TRPCError))
      loopLog.error('The times of model calls cannot be read', {
        error,
        operationId: operation.id,
      });
    return { llmCalls: [], nextOffset: undefined };
  });
  return {
    ...head,
    engine: 'go-v1',
    acceptedAtMs: operation.startedAt?.getTime(),
    waitMs: operation.humanWaitingTimeMs ?? undefined,
    browser: loopBrowserTimingSchema.safeParse(operation.metadata.loopBrowserTiming).data,
    ...calls,
  };
}
