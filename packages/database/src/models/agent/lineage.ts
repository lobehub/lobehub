import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import { agents } from '../../schemas';
import { type AgentModelContext } from './context';

/** Far above any real chain; bounds the walk if a row were ever its own ancestor. */
const MAX_LINEAGE_DEPTH = 50;

const MAX_LINEAGE_CHILDREN = 100;

/** One agent of a creation chain, as much of it as the caller may see. */
export interface AgentLineageNode {
  /** `false` when the agent was deleted or the caller cannot see it: only `id` is known. */
  available: boolean;
  avatar: string | null;
  createdAt: Date | null;
  id: string;
  name: string | null;
  title: string | null;
}

const nodeColumns = {
  avatar: agents.avatar,
  createdAt: agents.createdAt,
  id: agents.id,
  name: agents.name,
  title: agents.title,
};

/**
 * Who created an agent, who created that one, and so on up to the agent a
 * person created; plus the agents it created itself.
 *
 * The walk goes through agents of the same scope the caller cannot see (another
 * member's private agent, one in the recycle bin) so the chain does not break
 * there, but only their ids are returned. It ends at a purged agent.
 *
 * Returns `null` when the agent itself is not visible to the caller.
 */
export const getLineage = async (ctx: AgentModelContext, agentId: string) => {
  const [agent] = await ctx.db
    .select({
      ...nodeColumns,
      createdByOperationId: agents.createdByOperationId,
      userId: agents.userId,
    })
    .from(agents)
    .where(and(eq(agents.id, agentId), ctx.ownership()))
    .limit(1);
  if (!agent) return null;

  const sameScope = ctx.workspaceId
    ? sql`a.workspace_id = ${ctx.workspaceId}`
    : sql`a.workspace_id IS NULL AND a.user_id = ${ctx.userId}`;

  const [chain, children] = await Promise.all([
    ctx.db.execute(sql`
      WITH RECURSIVE chain AS (
        SELECT a.created_by_agent_id AS creator_id, 1 AS depth
        FROM agents a
        WHERE a.id = ${agentId}
        UNION ALL
        SELECT a.created_by_agent_id, c.depth + 1
        FROM agents a
        JOIN chain c ON a.id = c.creator_id
        WHERE c.depth < ${MAX_LINEAGE_DEPTH} AND ${sameScope}
      )
      SELECT creator_id FROM chain WHERE creator_id IS NOT NULL ORDER BY depth
    `),
    ctx.db
      .select(nodeColumns)
      .from(agents)
      .where(and(eq(agents.createdByAgentId, agentId), ctx.ownership()))
      .orderBy(asc(agents.createdAt))
      .limit(MAX_LINEAGE_CHILDREN),
  ]);

  const ancestorIds = (chain.rows as { creator_id: string }[]).map((row) => row.creator_id);
  const visible = ancestorIds.length
    ? await ctx.db
        .select(nodeColumns)
        .from(agents)
        .where(and(inArray(agents.id, ancestorIds), ctx.ownership()))
    : [];
  const visibleById = new Map(visible.map((row) => [row.id, row]));

  return {
    agent: { ...agent, available: true },
    /** Nearest first: the direct creator, then its creator. */
    ancestors: ancestorIds.map((id): AgentLineageNode => {
      const row = visibleById.get(id);
      return row
        ? { ...row, available: true }
        : { available: false, avatar: null, createdAt: null, id, name: null, title: null };
    }),
    children: children.map((row): AgentLineageNode => ({ ...row, available: true })),
  };
};
