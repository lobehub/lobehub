import { and, eq, sql } from 'drizzle-orm';

import { agentLoopAgentRevisions, agents } from '../../schemas';
import type { AgentModelContext } from './context';

/**
 * A default only affects topics created later. Keep the active grant revision
 * while changing that one property without rewriting a stale chat config.
 * The row identity includes ctid to distinguish multiple edits in one
 * transaction. Any unrelated UPDATE detaches a mapping automatically.
 */
export async function updateDefaultHarness(
  ctx: AgentModelContext,
  agentId: string,
  harness: 'go-v1' | 'legacy',
) {
  const where = and(eq(agents.id, agentId), ctx.ownership());
  return ctx.db.transaction(async (tx) => {
    const rowIdentity = sql<string>`xmin::text || ':' || ctid::text`;
    const [before] = await tx.select({ row: rowIdentity }).from(agents).where(where).for('update');
    if (!before) return;
    const [after] = await tx
      .update(agents)
      .set({
        chatConfig: sql`jsonb_set(coalesce(nullif(${agents.chatConfig}, 'null'::jsonb),'{}'::jsonb),'{newTopicHarness}',to_jsonb(${harness}::text))`,
        updatedAt: new Date(),
      })
      .where(where)
      .returning({ row: rowIdentity });
    if (!after) throw new Error('Agent update was not applied');
    // The conflict branch observes any preceding writer that held the row
    // lock, including when this transaction waited for it. Only consecutive
    // harness-only changes may inherit the same grant.
    const revisions = agentLoopAgentRevisions;
    return tx
      .insert(revisions)
      .values({ agentId, grantRow: before.row, writtenRow: after.row })
      .onConflictDoUpdate({
        target: revisions.agentId,
        set: {
          grantRow: sql`case when ${revisions.writtenRow}=${before.row} then ${revisions.grantRow} else ${before.row} end`,
          writtenRow: after.row,
        },
      });
  });
}
