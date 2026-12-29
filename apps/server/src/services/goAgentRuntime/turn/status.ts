import { and, eq, sql } from 'drizzle-orm';

import { messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';

import type { OperationStatusResult } from '../../agentRuntime/types';
import { isEnded } from '../host/operation';
import { acceptedTurn } from '../start/launch';
import { openTurn, type TurnCaller } from './access';

/** What a client that polls a run reads of it. Others do not see what it costs. */
export async function turnStatus(
  db: LobeChatDatabase,
  caller: TurnCaller,
  turnId: string,
): Promise<OperationStatusResult> {
  const { operation, scope } = await openTurn(db, turnId, caller);
  const { cost, createdAt, status, stepCount, topicId, updatedAt, usage } = operation;
  const owner = scope === 'owner';
  const [{ count }] = topicId
    ? await db
        .select({ count: sql<number>`count(*)::int` })
        .from(messages)
        .where(
          and(
            eq(messages.topicId, topicId),
            sql`${messages.metadata} ->> 'operationId' = ${turnId}`,
            notTrashed(messages.isDeleted),
          ),
        )
    : [{ count: 0 }];
  const { generation, historyRev } = acceptedTurn(operation) ?? {};
  const failed = status === 'abandoned' || status === 'error';
  const totalSteps = stepCount ?? 0;
  const totalCost = owner ? Number(operation.totalCost ?? 0) : 0;
  return {
    currentState: {
      lastModified: updatedAt.toISOString(),
      status,
      stepCount: totalSteps,
      ...(owner && operation.totalCost !== null && { cost: cost ?? { total: totalCost } }),
      ...(owner &&
        operation.totalTokens !== null && {
          usage: usage ?? { llm: { tokens: { total: operation.totalTokens } } },
        }),
      ...(failed && { error: operation.error?.message }),
    },
    hasError: failed,
    isActive: !isEnded(operation),
    isCompleted: status === 'done',
    metadata: { engine: 'go-v1', generation, historyRev },
    needsHumanInput: status === 'waiting_for_human',
    operationId: turnId,
    stats: {
      lastActiveTime: Math.max(0, Date.now() - updatedAt.getTime()),
      totalCost,
      totalMessages: count,
      totalSteps,
      uptime: operation.processingTimeMs ?? Math.max(0, Date.now() - createdAt.getTime()),
    },
  };
}
