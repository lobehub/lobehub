import type { ToolExecuteData } from '@lobechat/agent-gateway-client';
import type { LoopClientResult, LoopClientTool } from '@lobechat/types';
import { and, eq, sql } from 'drizzle-orm';

import { messagePlugins, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';
import { SignalStatus } from '@/server/modules/AgentLoop/proto/signal_pb';

import type { HostOperation } from '../host/operation';
import { openOwnTurn, type TurnCaller } from './access';
import { takeResult } from './deviceResult';
import type { TurnServices } from './services';

type Services = Pick<TurnServices, 'db' | 'signal' | 'store'>;

/** The call as the previous engine sends it to a client. */
async function clientCall(
  db: LobeChatDatabase,
  { agentId, appContext, chatGroupId, id, taskId, threadId, topicId, userId }: HostOperation,
  dispatchId: string,
): Promise<Omit<ToolExecuteData, 'executionTimeoutMs'> | undefined> {
  const [row] = await db
    .select({
      apiName: messagePlugins.apiName,
      arguments: messagePlugins.arguments,
      assistantMessageId: messages.parentId,
      identifier: messagePlugins.identifier,
      toolCallId: messagePlugins.toolCallId,
      toolMessageId: messages.id,
    })
    .from(messages)
    .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
    .where(
      and(
        eq(messages.topicId, topicId ?? ''),
        eq(messages.userId, userId),
        sql`${messages.metadata} ->> 'operationId' = ${id}`,
        sql`${messages.metadata} #>> '{loopAction,dispatchId}' = ${dispatchId}`,
        notTrashed(messages.isDeleted),
      ),
    );
  if (!row?.apiName || !row.identifier || !row.toolCallId) return;
  const { documentId, scope, sourceMessageId } = appContext ?? {};
  return {
    agentId,
    apiName: row.apiName,
    arguments: row.arguments ?? '',
    assistantMessageId: row.assistantMessageId ?? undefined,
    documentId,
    groupId: chatGroupId ?? undefined,
    identifier: row.identifier,
    rootOperationId: id,
    scope,
    sourceMessageId,
    taskId,
    threadId,
    toolCallId: row.toolCallId,
    toolMessageId: row.toolMessageId,
    topicId,
  };
}

/**
 * Lets one window of the user run a call. The same window may ask again, for
 * example when it did not get the answer. Undefined when another one was faster
 * or the call is over.
 */
export async function claimTool(
  { db, signal }: Services,
  caller: TurnCaller,
  { clientId, dispatchId, turnId }: { clientId: string; dispatchId: string; turnId: string },
): Promise<LoopClientTool | undefined> {
  const operation = await openOwnTurn(db, turnId, caller);
  const call = await clientCall(db, operation, dispatchId);
  if (!call) return;
  const answer = await signal({
    actorId: caller.userId,
    kind: { case: 'claimClientTool', value: { clientId, dispatchId } },
    signalId: `claim:${dispatchId}:${clientId}`,
    turnId,
  });
  if (answer?.status !== SignalStatus.ACCEPTED && answer?.status !== SignalStatus.DUPLICATE) return;
  return { call, grant: answer.grant };
}

/** Takes what the window that claimed a call got. False when it had no right to it. */
export async function receiveTool(
  services: Services,
  caller: TurnCaller,
  { grant, result, turnId, ...rest }: LoopClientResult,
): Promise<boolean> {
  await openOwnTurn(services.db, turnId, caller);
  return takeResult(services, turnId, result, { dispatchId: rest.dispatchId, grant });
}
