import { resolveRunRootAgentId } from '@lobechat/agent-runtime';
import type { ExecSubAgentResult } from '@lobechat/types';
import { and, eq, or, sql } from 'drizzle-orm';

import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { subAgentSteerId, type TurnChild } from '@/server/services/aiAgent/subAgentRuns';

import type { ChildLauncher, ChildParent } from '../host/children';
import type { HostOperation } from '../host/operation';
import { turnFollowUps } from '../turn/followUps';
import { acceptedTurn } from './launch';

/** Loaded late, because starting a run reaches most of the server. */
const serviceOf = async (db: LobeChatDatabase, { operation }: ChildParent) => {
  const { AiAgentService } = await import('../../aiAgent');
  return new AiAgentService(db, operation.userId, {
    // A channel's conversation belongs to its sender.
    includeShareVisitor: !!operation.appContext?.channelBinding,
    workspaceId: operation.workspaceId ?? undefined,
  });
};

/** The run an earlier try of the call started, on either engine. */
async function startedRun(db: LobeChatDatabase, { operation }: ChildParent, turnId: string) {
  const [run] = await db
    .select()
    .from(agentOperations)
    .where(
      and(
        eq(agentOperations.parentOperationId, operation.id),
        or(
          eq(agentOperations.id, turnId),
          // An external agent has an ID of its own. Its bridge names the call.
          sql`${agentOperations.metadata} -> '_hooks' @> ${JSON.stringify([
            { webhook: { body: { childTurnId: turnId } } },
          ])}::jsonb`,
        ),
      ),
    );
  return run as HostOperation | undefined;
}

function childOf(
  { dispatchId, operation, run }: ChildParent,
  turnId: string,
  isMember = false,
): TurnChild {
  const accepts = acceptedTurn(operation)?.followUpSettings;
  return {
    dispatchId,
    // A member streams to the supervisor's client, so it renders what that declared.
    ...(isMember && {
      inherited: {
        artboardWorksAccepted: accepts?.acceptsArtboardWorks === true,
        fileWorksAccepted: accepts?.acceptsFileWorks === true,
        imageToolErrorCardAccepted: accepts?.acceptsImageToolErrorCard === true,
      },
    }),
    kind: 'child',
    parentTurn: operation.id,
    rootAgentId: resolveRunRootAgentId({
      agentId: operation.agentId ?? undefined,
      lineage: { ...run.lineage, parentOperationId: operation.parentOperationId ?? undefined },
    }),
    sourceId: dispatchId,
    turnId,
  };
}

/**
 * Starts the sub-agents and group members of a turn the way the previous
 * engine does. Which engine then runs one depends on its agent.
 */
export const childLauncher = (db: LobeChatDatabase): ChildLauncher => ({
  cancelSubAgent: async (params, parent) =>
    (await serviceOf(db, parent)).cancelVirtualSubAgent(params),

  startMember: async ({ turnId, ...params }, parent) => {
    const earlier = await startedRun(db, parent, turnId);
    if (earlier)
      return { operationId: earlier.id, started: true, threadId: earlier.threadId ?? undefined };
    return (await serviceOf(db, parent)).execGroupMember(params, childOf(parent, turnId, true));
  },

  startSubAgent: async ({ turnId, ...params }, parent): Promise<ExecSubAgentResult> => {
    const { dispatchId, operation } = parent;
    const { threadId, topicId } = params;
    const earlier = await startedRun(db, parent, turnId);
    if (earlier)
      return {
        assistantMessageId: acceptedTurn(earlier)?.assistantMessageId ?? '',
        operationId: earlier.id,
        success: true,
        threadId: earlier.threadId ?? '',
      };
    // The first try may have handed the instruction to a run that went on.
    const steered =
      threadId &&
      (await turnFollowUps(db)?.given(
        { threadId, topicId, userId: operation.userId },
        subAgentSteerId(dispatchId),
      ));
    if (steered)
      return { assistantMessageId: '', operationId: '', steered: true, success: true, threadId };

    return (await serviceOf(db, parent)).execVirtualSubAgent(params, childOf(parent, turnId));
  },
});
