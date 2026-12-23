import type { ServerDefaultRelayUsage } from '@lobechat/types';
import { and, eq, sql } from 'drizzle-orm';

import { agentOperations } from '../schemas/agentOperations';
import type { LobeChatDatabase } from '../type';
import { buildWorkspaceWhere } from '../utils/workspace';

/**
 * Accumulate the real platform charge of one server-default heterogeneous
 * model call onto its operation.
 *
 * Each relayed call adds the same `usage.cost` the spend ledger charges, plus
 * its token counts. The increments are computed entirely in SQL so concurrent
 * callbacks on one operation never lose an increment, and a missing
 * `serverDefaultRelayUsage` object counts as all zeros. `status` is
 * deliberately not part of the predicate: the terminal callback can land after
 * the run has already been marked done.
 *
 * @returns `true` when a matching server-default operation row was updated.
 */
export const addServerDefaultRelayUsage = async (
  db: LobeChatDatabase,
  owner: { userId: string; workspaceId?: string },
  operationId: string,
  delta: Omit<ServerDefaultRelayUsage, 'calls' | 'source'>,
): Promise<boolean> => {
  const amount = (value: number) => (Number.isFinite(value) && value >= 0 ? value : 0);
  const costUsd = amount(delta.costUsd);
  const inputTokens = amount(delta.inputTokens);
  const outputTokens = amount(delta.outputTokens);
  const totalTokens = amount(delta.totalTokens);
  const metadata = agentOperations.metadata;

  const [row] = await db
    .update(agentOperations)
    .set({
      // `jsonb_build_object` takes `any`, so every parameter feeding it needs
      // an explicit cast — Postgres cannot infer a placeholder's type (42P18).
      metadata: sql`jsonb_set(
          coalesce(${metadata}, '{}'::jsonb),
          '{serverDefaultRelayUsage}',
          jsonb_build_object(
            'calls', coalesce((${metadata} #>> '{serverDefaultRelayUsage,calls}')::numeric, 0) + 1,
            'costUsd', coalesce((${metadata} #>> '{serverDefaultRelayUsage,costUsd}')::numeric, 0) + ${costUsd}::numeric,
            'inputTokens', coalesce((${metadata} #>> '{serverDefaultRelayUsage,inputTokens}')::numeric, 0) + ${inputTokens}::numeric,
            'outputTokens', coalesce((${metadata} #>> '{serverDefaultRelayUsage,outputTokens}')::numeric, 0) + ${outputTokens}::numeric,
            'totalTokens', coalesce((${metadata} #>> '{serverDefaultRelayUsage,totalTokens}')::numeric, 0) + ${totalTokens}::numeric,
            'source', coalesce(${metadata} #>> '{serverDefaultRelayUsage,source}', 'relay')
          ),
          true
        )`,
    })
    .where(
      and(
        eq(agentOperations.id, operationId),
        buildWorkspaceWhere(owner, agentOperations),
        sql`${metadata}->>'serverDefaultHeterogeneous' = 'true'`,
      ),
    )
    .returning({ id: agentOperations.id });
  return Boolean(row);
};
