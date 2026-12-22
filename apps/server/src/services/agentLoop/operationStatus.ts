import type { ModelUsage } from '@lobechat/types';
import { and, eq, sql } from 'drizzle-orm';

import { messageLinks } from '@/database/models/agentTurn/messageLinks';
import { modelRequests } from '@/database/models/agentTurn/modelRequests';
import { toolRequests } from '@/database/models/agentTurn/toolRequests';
import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { readableOperationSource } from '@/database/utils/operationSource';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';

import type { OperationStatusResult } from '../agentRuntime/types';
import type { Scope } from './state';
import { readTurn } from './transaction';
import { authorizeProjection } from './views';

// Keep the two snapshots on the same scale, including explicit zeroes and
// prices more precise than the operation table's rounded total_cost column.
const counters = [
  'totalInputTokens',
  'totalOutputTokens',
  'totalTokens',
  'inputCachedTokens',
  'inputWriteCacheTokens',
  'inputCacheMissTokens',
  'outputReasoningTokens',
  'cost',
  'credits',
] as const satisfies (keyof ModelUsage)[];

function reportedUsage(source: 'committed' | 'latest') {
  const fields = counters.map((key) =>
    source === 'latest'
      ? sql`${key}::text, sum((${modelRequests.usage}->>${key}::text)::numeric)`
      : sql`${key}::text, ${agentOperations.usage}->${key}::text`,
  );
  return sql<
    Pick<ModelUsage, (typeof counters)[number]>
  >`jsonb_strip_nulls(jsonb_build_object(${sql.join(fields, sql`, `)}))`;
}

// Receipt updates can race the final Commit. Aggregate only for an authorized
// owner requesting an unresolved operation. This reuses the attempt count's
// scan and never loads raw completion data or updates the sealed history.
function receiptSummary(db: LobeChatDatabase, operationId: string, reconcile: boolean) {
  const latest = reconcile ? reportedUsage('latest') : sql<null>`null`;
  return db
    .select({
      attempts: sql<number>`count(*)::int`.as('attempts'),
      latest: latest.as('latest'),
    })
    .from(modelRequests)
    .where(eq(modelRequests.turnId, operationId))
    .as('receipt_summary');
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
  const reconcile = owner && done && !!state.branchId && !!state.needsReconciliation;
  const receipts = receiptSummary(db, operationId, reconcile);
  const [stats] = await db
    .select({
      stepCount: agentOperations.stepCount,
      totalCost: agentOperations.totalCost,
      committed: reconcile ? reportedUsage('committed') : sql<null>`null`,
      totalTokens: agentOperations.totalTokens,
      attempts: receipts.attempts,
      latest: receipts.latest,
      messages: sql<number>`(select count(distinct ${messageLinks.messageId})::int from ${messageLinks} where ${messageLinks.topicId}=${row.topicId} and ${messageLinks.turnId}=${operationId})`,
      approval: sql<boolean>`exists(select 1 from ${toolRequests} where ${toolRequests.ownerTurn}=${operationId} and ${toolRequests.status}='pending' and ${toolRequests.deadline}>now())`,
    })
    .from(agentOperations)
    .crossJoin(receipts)
    .where(and(eq(agentOperations.id, operationId), readableOperationSource()));
  if (!stats) return null;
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
    metadata: {
      engine: 'go-v1',
      generation: state.generation,
      historyRev: state.historyRev,
      // Both are cumulative snapshots. They must never be added together.
      ...(reconcile &&
        stats.latest &&
        Object.keys(stats.latest).length && {
          usageReconciliation: {
            committed: stats.committed,
            latest: stats.latest,
          },
        }),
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
