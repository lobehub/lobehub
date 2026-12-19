import { eq, sql } from 'drizzle-orm';

import {
  agentLoopActions,
  agentLoopAttempts,
  agentLoopHistory,
  agentOperations,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';

import type { OperationStatusResult } from '../agentRuntime/types';
import type { Scope } from './state';
import { readTurn } from './transaction';
import { authorizeProjection } from './views';

/** Compatibility for polling clients. Return bounded counters, not the model
 * request, private action arguments, trace history or live coordinator state. */
export async function loopOperationStatus(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  caller: Scope,
  operationId: string,
): Promise<OperationStatusResult | null> {
  const turn = await readTurn(db, deployment, operationId);
  const owner = (await authorizeProjection(turn, caller)) === 'owner';
  const { state, row } = turn;
  const [stats] = await db
    .select({
      stepCount: agentOperations.stepCount,
      totalCost: agentOperations.totalCost,
      totalTokens: agentOperations.totalTokens,
      attempts: sql<number>`(select count(*)::int from ${agentLoopAttempts} where ${agentLoopAttempts.turnId}=${operationId})`,
      messages: sql<number>`(select count(distinct ${agentLoopHistory.messageId})::int from ${agentLoopHistory} where ${agentLoopHistory.turnId}=${operationId})`,
      approval: sql<boolean>`exists(select 1 from ${agentLoopActions} where ${agentLoopActions.ownerTurn}=${operationId} and ${agentLoopActions.status}='pending' and ${agentLoopActions.deadline}>now())`,
    })
    .from(agentOperations)
    .where(eq(agentOperations.id, operationId));
  if (!stats) return null;
  const done = state.phase === 'committed';
  const parked = state.phase === 'parked';
  const needsHumanInput = owner && !done && parked && stats.approval;
  const status = done
    ? row.status
    : needsHumanInput
      ? 'waiting_for_human'
      : parked
        ? 'waiting_for_async_tool'
        : 'running';
  const totalSteps = done ? (stats.stepCount ?? stats.attempts) : stats.attempts;
  const totalCost = owner ? Number(stats.totalCost ?? 0) : 0;
  return {
    currentState: {
      status,
      stepCount: totalSteps,
      lastModified: row.updatedAt.toISOString(),
      ...(owner && stats.totalCost !== null && { cost: { total: totalCost } }),
      ...(owner &&
        stats.totalTokens !== null && { usage: { llm: { tokens: { total: stats.totalTokens } } } }),
    },
    hasError: status === 'error',
    isActive: !done,
    isCompleted: status === 'done',
    needsHumanInput,
    operationId,
    metadata: { engine: 'go-v1', generation: state.generation, historyRev: state.historyRev },
    stats: {
      totalCost,
      totalSteps,
      totalMessages: stats.messages,
      uptime: row.processingTimeMs ?? Math.max(0, Date.now() - row.createdAt.getTime()),
      lastActiveTime: Math.max(0, Date.now() - row.updatedAt.getTime()),
    },
  };
}
