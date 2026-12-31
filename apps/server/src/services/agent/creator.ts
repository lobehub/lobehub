import type { AgentCreator } from '@/database/models/agent';
import { AgentOperationModel } from '@/database/models/agentOperation';
import type { LobeChatDatabase } from '@/database/type';
import { assertAgentUsableBy } from '@/database/utils/agent-access';
import { HETERO_OPERATION_JWT_PURPOSE } from '@/libs/trpc/utils/internalJwt';

interface AgentCreatorRequest {
  /**
   * The agent the caller says it runs as. Used only when no run can be
   * confirmed, e.g. a run that lives in the desktop app and has no row here.
   */
  agentId?: string;
  /** The run the caller says it belongs to (`LOBEHUB_OPERATION_ID`). */
  operationId?: string;
}

interface AgentCreatorContext {
  db: LobeChatDatabase;
  /** The verified token of the request; a run's token names its run. */
  oidcAuth?: Record<string, unknown> | null;
  userId: string;
  workspaceId?: string | null;
}

/**
 * The agent to record as the creator of a new agent, or `undefined` when a
 * person creates it.
 *
 * A run's own token is the strongest proof and wins over what the request
 * claims. A claimed run counts only while it runs and only when the caller
 * started it, so an id left in a shell credits nobody. Best effort: a failed
 * lookup never fails the creation.
 */
export const resolveAgentCreator = async (
  ctx: AgentCreatorContext,
  request: AgentCreatorRequest = {},
): Promise<AgentCreator | undefined> => {
  const workspaceId = ctx.workspaceId ?? undefined;
  const tokenOperationId =
    ctx.oidcAuth?.purpose === HETERO_OPERATION_JWT_PURPOSE &&
    typeof ctx.oidcAuth.operation_id === 'string'
      ? ctx.oidcAuth.operation_id
      : undefined;
  const operationId = tokenOperationId ?? request.operationId;

  try {
    if (operationId) {
      const operation = await new AgentOperationModel(
        ctx.db,
        ctx.userId,
        workspaceId,
      ).findOwnOperationById(operationId);
      if (operation?.agentId && operation.userId === ctx.userId && operation.status === 'running')
        return { agentId: operation.agentId, operationId };
      // The server knows this run, and it does not vouch for the caller.
      if (operation || tokenOperationId) return;
    }

    if (!request.agentId) return;
    await assertAgentUsableBy(ctx.db, request.agentId, { userId: ctx.userId, workspaceId });
    return { agentId: request.agentId };
  } catch (error) {
    console.error('[agent] Failed to resolve the agent creating an agent', error);
  }
};

/** The creator of an agent made by a tool: the agent whose run called it. */
export const toolAgentCreator = (ctx: {
  agentId?: string;
  operationId?: string;
}): AgentCreator | undefined =>
  ctx.agentId ? { agentId: ctx.agentId, operationId: ctx.operationId } : undefined;
