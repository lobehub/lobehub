import type { Cost, Usage } from '@lobechat/agent-runtime';
import { and, eq, sql } from 'drizzle-orm';

import { recomputeTopicUsage } from '@/database/models/topicUsage';
import { agentOperations as operations, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { executionDeployment } from './execution';
import { modelRequests } from './execution/modelRequests';
import { accumulateModels, reconcileParents, rollup } from './operationUsage';
import { lockBranch } from './transaction';

/** A late receipt can adjust counters only. Lock against Commit, then read
 * the latest versions so two corrections finishing out of order converge.
 * Only the adopted attempt owns the visible answer. Retries count towards
 * the operation even if their output was discarded. */
export async function reconcileUsage(db: LobeChatDatabase, turnId: string, attemptId: string) {
  const deployment = executionDeployment(db);
  const changed = await db.transaction(async (tx) => {
    await lockBranch(tx as unknown as LobeChatDatabase, turnId);
    const [row] = await tx
      .select({
        id: operations.id,
        userId: operations.userId,
        topicId: operations.topicId,
        workspaceId: operations.workspaceId,
        completedAt: operations.completedAt,
        cost: operations.cost,
        usage: operations.usage,
      })
      .from(operations)
      .where(
        and(
          eq(operations.id, turnId),
          sql`${operations.metadata}#>>'{loop,deploymentId}'=${deployment.LOOP_DEPLOYMENT_ID}`,
        ),
      )
      .for('update');
    if (!row?.topicId) return;
    // Reuse the explicitly bound execution client across this transaction.
    const attempts = await modelRequests(db, turnId);
    const adopted = attempts.find((attempt) => attempt.attemptId === attemptId);
    if (!adopted?.usage) return;
    const updated = await tx
      .update(messages)
      .set({
        usage: adopted.usage,
        metadata: sql`${messages.metadata}||${JSON.stringify(adopted.usage)}::jsonb`,
        updatedAt: messages.updatedAt,
      })
      .where(
        and(
          eq(messages.userId, row.userId),
          eq(messages.topicId, row.topicId),
          eq(messages.role, 'assistant'),
          sql`${messages.workspaceId} IS NOT DISTINCT FROM ${row.workspaceId}`,
          sql`${messages.metadata}#>>'{loopLink,turnId}'=${turnId}`,
          sql`${messages.metadata}#>>'{loopLink,attemptId}'=${attemptId}`,
          sql`${messages.usage} IS DISTINCT FROM ${JSON.stringify(adopted.usage)}::jsonb`,
        ),
      )
      .returning({ id: messages.id });
    // Lock and write the operation before rolling up the topic, just as in
    // Commit. An active turn still needs the visible answer's usage corrected.
    let completed = false;
    if (row.completedAt && row.usage?.llm && row.cost?.llm) {
      const priorUsage = row.usage as unknown as Usage;
      const priorCost = row.cost as unknown as Cost;
      const models = accumulateModels(attempts);
      if (models.usage && models.cost && models.usage.llm.apiCalls === priorUsage.llm.apiCalls) {
        const usage: Usage = {
          ...priorUsage,
          llm: { ...priorUsage.llm, tokens: models.usage.llm.tokens },
        };
        const cost: Cost = {
          ...priorCost,
          llm: models.cost.llm,
          total: priorCost.tools.total + models.cost.llm.total,
        };
        const totals = await rollup(tx as unknown as LobeChatDatabase, row, usage, cost);
        await tx
          .update(operations)
          .set({
            ...totals,
            cost: { ...cost },
            usage: { ...usage },
            updatedAt: operations.updatedAt,
          })
          .where(
            and(
              eq(operations.id, turnId),
              sql`(${operations.usage}, ${operations.cost}) IS DISTINCT FROM (${JSON.stringify(usage)}::jsonb, ${JSON.stringify(cost)}::jsonb)`,
            ),
          );
        completed = true;
      }
    }
    if (updated.length)
      await recomputeTopicUsage(tx, row.userId, row.topicId, row.workspaceId ?? undefined, {});
    return completed;
  });
  if (changed) await reconcileParents(db, turnId);
}
