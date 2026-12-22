import { and, eq, sql } from 'drizzle-orm';

import { agents } from '../../schemas';
import type { AgentModelContext } from './context';

/** This exemption is valid only for a row written by updateDefaultHarness.
 * Every other writer changes xmin, including a revert to identical grants. */
export const agentGrantStamp = (identity = sql`agents`) => sql<string>`case
  when ${identity}.metadata #>> '{loopGrant,xid}' = ${identity}.xmin::text
    then ${identity}.metadata #>> '{loopGrant,grant}'
  else ${identity}.xmin::text || ':' || ${identity}.ctid::text end`;

export function stripGrantStamp<T extends { metadata?: unknown }>(agent: T): T {
  const value = agent.metadata;
  if (!value || typeof value !== 'object' || !('loopGrant' in value)) return agent;
  const { loopGrant: _serverOnly, ...metadata } = value;
  return { ...agent, metadata };
}

/** Capture the previous grant under the row lock. UPDATE re-evaluates its
 * expressions after waiting for a concurrent writer. The row clock changes on
 * a subsequent settings/credential write without any invalidation job. */
export async function updateDefaultHarness(
  ctx: AgentModelContext,
  agentId: string,
  harness: 'go-v1' | 'legacy',
) {
  return ctx.db
    .update(agents)
    .set({
      chatConfig: sql`jsonb_set(coalesce(nullif(${agents.chatConfig}, 'null'::jsonb),'{}'::jsonb),'{newTopicHarness}',to_jsonb(${harness}::text))`,
      metadata: sql`jsonb_set(coalesce(nullif(${agents.metadata},'null'::jsonb),'{}'::jsonb),'{loopGrant}',
      jsonb_build_object('xid',pg_current_xact_id()::xid::text,'grant',${agentGrantStamp()}))`,
      updatedAt: new Date(),
    })
    .where(and(eq(agents.id, agentId), ctx.ownership()));
}
