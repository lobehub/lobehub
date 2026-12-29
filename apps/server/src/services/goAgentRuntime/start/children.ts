import { resolveRunRootAgentId } from '@lobechat/agent-runtime';
import type { ExecSubAgentResult } from '@lobechat/types';
import { and, eq, notInArray, or, sql } from 'drizzle-orm';

import { agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { endsWithGoDigest } from '@/database/utils/operationSource';
import { subAgentSteerId, type TurnChild } from '@/server/services/aiAgent/subAgentRuns';

import type { ChildLauncher, ChildParent } from '../host/children';
import { endedStatuses, type HostOperation } from '../host/operation';
import { turnFollowUps } from '../turn/followUps';
import { isTurn } from '../turn/identity';
import { turnServices } from '../turn/services';
import { stopTurn } from '../turn/stop';
import { acceptedTurn } from './launch';

/** Loaded late, because starting a run reaches most of the server. */
const serviceOf = async (db: LobeChatDatabase, operation: HostOperation) => {
  const { AiAgentService } = await import('../../aiAgent');
  return new AiAgentService(db, operation.userId, {
    // A channel's conversation belongs to its sender.
    includeShareVisitor: !!operation.appContext?.channelBinding,
    workspaceId: operation.workspaceId ?? undefined,
  });
};

/** The run an earlier try of the call started, on either engine. */
async function startedRun(db: LobeChatDatabase, { operation }: ChildParent, key: string) {
  const [run] = await db
    .select()
    .from(agentOperations)
    .where(
      and(
        eq(agentOperations.parentOperationId, operation.id),
        or(
          endsWithGoDigest(key),
          // An external agent has an ID of its own. Its bridge names the call.
          sql`${agentOperations.metadata} -> '_hooks' @> ${JSON.stringify([
            { webhook: { body: { childKey: key } } },
          ])}::jsonb`,
        ),
      ),
    );
  return run as HostOperation | undefined;
}

/** What these calls started and has not ended, on either engine. */
const runningChildren = (db: LobeChatDatabase, { id }: HostOperation, dispatchIds: string[]) =>
  db
    .select()
    .from(agentOperations)
    .where(
      and(
        eq(agentOperations.parentOperationId, id),
        notInArray(agentOperations.status, [...endedStatuses]),
        or(
          ...dispatchIds.flatMap((dispatchId) => [
            sql`${agentOperations.metadata} #>> '{loop,parentDispatchId}' = ${dispatchId}`,
            sql`${agentOperations.metadata} -> '_hooks' @> ${JSON.stringify([
              { webhook: { body: { parentDispatchId: dispatchId } } },
            ])}::jsonb`,
          ]),
        ),
      ),
    );

async function stopChild(db: LobeChatDatabase, operation: HostOperation) {
  const { id, threadId, topicId, userId } = operation;
  if (isTurn(id)) return stopTurn(turnServices(db), id, { actorId: userId });
  const { success } = await (
    await serviceOf(db, operation)
  ).interruptTask({
    operationId: id,
    threadId: threadId ?? undefined,
    topicId: topicId ?? undefined,
  });
  if (!success) throw new Error(`The external agent ${id} could not be stopped`);
}

function childOf(
  { dispatchId, operation, run }: ChildParent,
  key: string,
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
    key,
    kind: 'child',
    parentTurn: operation.id,
    rootAgentId: resolveRunRootAgentId({
      agentId: operation.agentId ?? undefined,
      lineage: { ...run.lineage, parentOperationId: operation.parentOperationId ?? undefined },
    }),
    sourceId: dispatchId,
  };
}

/**
 * Starts the sub-agents and group members of a turn the way the previous
 * engine does. Which engine then runs one depends on its agent.
 */
export const childLauncher = (db: LobeChatDatabase): ChildLauncher => ({
  cancelSubAgent: async (params, parent) =>
    (await serviceOf(db, parent.operation)).cancelVirtualSubAgent(params),

  startMember: async ({ key, ...params }, parent) => {
    const earlier = await startedRun(db, parent, key);
    if (earlier)
      return { operationId: earlier.id, started: true, threadId: earlier.threadId ?? undefined };
    return (await serviceOf(db, parent.operation)).execGroupMember(
      params,
      childOf(parent, key, true),
    );
  },

  startSubAgent: async ({ key, ...params }, parent): Promise<ExecSubAgentResult> => {
    const { dispatchId, operation } = parent;
    const { threadId, topicId } = params;
    const earlier = await startedRun(db, parent, key);
    if (earlier)
      return {
        assistantMessageId: acceptedTurn(earlier)?.assistantMessageId ?? '',
        ...(isTurn(earlier.id) && { engine: 'go-v1' }),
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

    return (await serviceOf(db, parent.operation)).execVirtualSubAgent(
      params,
      childOf(parent, key),
    );
  },

  stopStarted: async (operation, dispatchIds) => {
    const running = await runningChildren(db, operation, dispatchIds);
    const results = await Promise.allSettled(running.map((child) => stopChild(db, child)));
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  },
});
