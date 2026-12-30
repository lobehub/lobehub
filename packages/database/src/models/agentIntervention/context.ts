import { and, asc, eq, getTableColumns, inArray, isNull } from 'drizzle-orm';

import {
  type AgentInterventionItem,
  agentInterventionResolutions,
  agentInterventions,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';

/**
 * The scope every `AgentInterventionModel` helper runs in, passed as the first
 * argument instead of `this` so the helper modules never import the class.
 */
export interface AgentInterventionContext {
  db: LobeChatDatabase;
  family?: AgentInterventionFamily;
  userId: string;
  workspaceId?: string;
}

export type AgentInterventionFamily = 'agent' | 'mcp';

export const agentInterventionSources = ['runtime', 'heterogeneous'] as const;
export type StandardSource = (typeof agentInterventionSources)[number];
export const isStandardSource = (source: string): source is StandardSource =>
  agentInterventionSources.some((allowed) => allowed === source);

export const familyFilter = (
  column: typeof agentInterventions.source | typeof agentInterventionResolutions.source,
  family: AgentInterventionFamily = 'agent',
) => (family === 'mcp' ? eq(column, 'mcp') : inArray(column, agentInterventionSources));

const {
  customExecutionAttempt: _customExecutionAttempt,
  customExecutionInputHash: _customExecutionInputHash,
  customExecutionLeaseExpiresAt: _customExecutionLeaseExpiresAt,
  customExecutionLeaseToken: _customExecutionLeaseToken,
  customExecutionResult: _customExecutionResult,
  customExecutionState: _customExecutionState,
  ...publicResolutionColumns
} = getTableColumns(agentInterventionResolutions);

export { publicResolutionColumns };

export const ownership = (ctx: AgentInterventionContext) =>
  and(
    eq(agentInterventions.userId, ctx.userId),
    familyFilter(agentInterventions.source, ctx.family),
    ctx.workspaceId
      ? eq(agentInterventions.workspaceId, ctx.workspaceId)
      : isNull(agentInterventions.workspaceId),
  );

export const resolutionOwnership = (ctx: AgentInterventionContext) =>
  and(
    eq(agentInterventionResolutions.userId, ctx.userId),
    familyFilter(agentInterventionResolutions.source, ctx.family),
    ctx.workspaceId
      ? eq(agentInterventionResolutions.workspaceId, ctx.workspaceId)
      : isNull(agentInterventionResolutions.workspaceId),
  );

export const ownerOnly = (ctx: AgentInterventionContext) =>
  and(
    eq(agentInterventions.userId, ctx.userId),
    familyFilter(agentInterventions.source, ctx.family),
  );

export const reload = async (
  ctx: AgentInterventionContext,
  id: string,
): Promise<AgentInterventionItem | undefined> => {
  const [row] = await ctx.db
    .select()
    .from(agentInterventions)
    .where(and(eq(agentInterventions.id, id), ownership(ctx)))
    .limit(1);
  return row;
};

export const reloadBatch = (
  ctx: AgentInterventionContext,
  operationId: string,
  batchId: string,
): Promise<AgentInterventionItem[]> =>
  ctx.db
    .select()
    .from(agentInterventions)
    .where(
      and(
        eq(agentInterventions.operationId, operationId),
        eq(agentInterventions.batchId, batchId),
        ownership(ctx),
      ),
    )
    .orderBy(asc(agentInterventions.itemIndex));
