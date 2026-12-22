import { and, eq, sql } from 'drizzle-orm';

import { agentOperations, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { readableOperationSource } from '@/database/utils/operationSource';
import { notTrashed } from '@/database/utils/softDelete';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';

import type { OperationStatusResult } from '../agentRuntime/types';
import { readSession } from './execution/interactions';
import { listTurnTools } from './execution/toolRequests';
import type { Scope } from './state';
import { readTurn } from './transaction';
import { authorizeProjection } from './views';

export async function hasPendingToolInput(
  db: LobeChatDatabase,
  turnId: string,
  deploymentId: string,
) {
  const actions = (await listTurnTools(db, turnId)).filter(
    (action) => action.deadline.getTime() > Date.now(),
  );
  if (actions.some((action) => action.status === 'pending')) return true;
  const claimed = actions.filter(
    (action) => action.status === 'claimed' && ['mcp', 'code', 'plugin'].includes(action.executor),
  );
  const entries = await Promise.all(
    claimed.map((action) => readSession(db, turnId, action.id, deploymentId)),
  );
  return entries.some((item) => item?.phase === 'input' && item.deadline.getTime() > Date.now());
}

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
  const done = state.phase === 'committed';
  const parked = state.phase === 'parked';
  // Completed operations must remain readable after all execution records
  // expire. Their usage and costs have already been reconciled in storage.
  const [stats] = await db
    .select({
      stepCount: agentOperations.stepCount,
      totalCost: agentOperations.totalCost,
      totalTokens: agentOperations.totalTokens,
      usage: agentOperations.usage,
      cost: agentOperations.cost,
      messages: sql<number>`(select count(*)::int from ${messages}
        where ${messages.topicId}=${row.topicId} and ${notTrashed(messages.isDeleted)}
        and ${messages.metadata}#>>'{loopLink,turnId}'=${operationId})`,
    })
    .from(agentOperations)
    .where(and(eq(agentOperations.id, operationId), readableOperationSource()));
  if (!stats) return null;
  const needsHumanInput =
    owner &&
    parked &&
    !state.external &&
    (await hasPendingToolInput(db, row.id, state.deploymentId));
  const status = done
    ? row.status
    : needsHumanInput
      ? 'waiting_for_human'
      : parked
        ? 'waiting_for_async_tool'
        : 'running';
  const totalSteps = stats.stepCount ?? 0;
  const totalCost = owner ? Number(stats.totalCost ?? 0) : 0;
  return {
    currentState: {
      status,
      stepCount: totalSteps,
      lastModified: row.updatedAt.toISOString(),
      ...(owner && stats.totalCost !== null && { cost: stats.cost ?? { total: totalCost } }),
      ...(owner &&
        stats.totalTokens !== null && {
          usage: stats.usage ?? { llm: { tokens: { total: stats.totalTokens } } },
        }),
    },
    hasError: status === 'error',
    isActive: !done,
    isCompleted: status === 'done',
    needsHumanInput,
    operationId,
    metadata: {
      engine: 'go-v1',
      generation: state.generation,
      historyRev: state.historyRev,
    },
    stats: {
      totalCost,
      totalSteps,
      totalMessages: stats.messages,
      uptime: row.processingTimeMs ?? Math.max(0, Date.now() - row.createdAt.getTime()),
      lastActiveTime: Math.max(0, Date.now() - row.updatedAt.getTime()),
    },
  };
}
