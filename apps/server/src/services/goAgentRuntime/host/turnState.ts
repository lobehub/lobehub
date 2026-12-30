import { type AgentRunLineage, type AgentState, isLastLlmCall } from '@lobechat/agent-runtime';
import type { TurnScope } from '@lobechat/proto/agent-runtime/input';
import { isAgentOperationInFlight } from '@lobechat/types';
import { deserializeParts } from '@lobechat/utils';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';

import { MessageModel } from '@/database/models/message';
import { messagePlugins, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';
import { isSuccessLikeCompletionReason } from '@/server/services/agentRuntime/completionReason';

import { acceptedTurn } from '../start/launch';
import type { HostOperation } from './operation';

export const includesVisitor = (operation: HostOperation, scope: TurnScope) =>
  !!scope.visitor || !!operation.appContext?.channelBinding;

/** The reason the previous engine would report for how the row ended. */
export const completionReason = ({ completionReason, status }: HostOperation) =>
  completionReason && isSuccessLikeCompletionReason(completionReason)
    ? completionReason
    : status === 'abandoned'
      ? 'error'
      : status;

/** The answers of the turn with their tool results, and the request it is judged by. */
async function readMessages(
  db: LobeChatDatabase,
  operation: HostOperation,
  scope: TurnScope,
): Promise<AgentState['messages']> {
  if (!operation.topicId) return [];
  const conversation = and(
    eq(messages.topicId, operation.topicId),
    operation.threadId ? eq(messages.threadId, operation.threadId) : isNull(messages.threadId),
    notTrashed(messages.isDeleted),
  );
  const answers = db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        conversation,
        eq(messages.role, 'assistant'),
        sql`${messages.metadata}->>'operationId'=${operation.id}`,
      ),
    );
  const [goal, turn] = await Promise.all([
    db
      .select({ id: messages.id })
      .from(messages)
      .where(and(conversation, eq(messages.role, 'user')))
      .orderBy(asc(messages.createdAt), asc(messages.id))
      .limit(1),
    db
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          conversation,
          or(
            inArray(messages.id, answers),
            and(eq(messages.role, 'tool'), inArray(messages.parentId, answers)),
          ),
        ),
      )
      .orderBy(asc(messages.createdAt), asc(messages.id)),
  ]);
  const ids = [...goal, ...turn].map(({ id }) => id);
  const rows = await new MessageModel(
    db,
    operation.userId,
    operation.workspaceId ?? undefined,
    undefined,
    { includeShareVisitor: includesVisitor(operation, scope) },
  ).queryByIds(ids, { allowShareVisitor: true });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    if (!row) return [];
    const parts = row.metadata?.isMultimodal ? deserializeParts(row.content) : undefined;
    return [parts ? { ...row, content: parts } : row];
  }) as AgentState['messages'];
}

/** Calls of the parked turn that still have no result. */
async function readWaitingCalls(db: LobeChatDatabase, assistantId: string | undefined) {
  if (!assistantId) return [];
  return db
    .select({
      apiName: messagePlugins.apiName,
      id: messagePlugins.toolCallId,
      identifier: messagePlugins.identifier,
    })
    .from(messagePlugins)
    .innerJoin(messages, eq(messages.id, messagePlugins.id))
    .where(
      and(
        eq(messages.parentId, assistantId),
        eq(messages.role, 'tool'),
        sql`coalesce(${messages.content},'')=''`,
        isNull(messagePlugins.error),
      ),
    );
}

/** The previous engine's state of a run, without its messages. */
export function operationState(operation: HostOperation, scope?: TurnScope): AgentState {
  const { appContext, forceFinish, llmCalls, maxSteps, metadata, stepCount } = operation;
  const maxLlmCalls = metadata?.maxLlmCalls as number | undefined;
  const timeLimit = metadata?.timeLimit;
  return {
    cost: operation.cost ?? undefined,
    createdAt: (operation.startedAt ?? operation.createdAt).toISOString(),
    error: operation.error ?? undefined,
    forceFinish: forceFinish ?? undefined,
    // The row does not say which limit it was. The time is checked last.
    forceFinishReason: forceFinish
      ? timeLimit &&
        !(maxSteps && (stepCount ?? 0) > maxSteps) &&
        !isLastLlmCall({ llmCalls: llmCalls ?? undefined, maxLlmCalls })
        ? 'time_limit'
        : 'step_limit'
      : undefined,
    host: { hooks: metadata?._hooks },
    interruption: operation.interruption ?? undefined,
    llmCalls: llmCalls ?? undefined,
    maxLlmCalls,
    maxSteps: maxSteps ?? undefined,
    modelRuntimeConfig: { model: operation.model, provider: operation.provider },
    operationId: operation.id,
    origin: {
      agentId: operation.agentId ?? undefined,
      assistantMessageId: acceptedTurn(operation)?.assistantMessageId,
      documentId: appContext?.documentId,
      groupId: operation.chatGroupId ?? undefined,
      lineage: {
        ...(metadata?.lineage as AgentRunLineage | undefined),
        parentOperationId: operation.parentOperationId ?? undefined,
      },
      scope: appContext?.scope,
      sessionId: appContext?.sessionId,
      signal: metadata?.agentSignal,
      sourceMessageId: appContext?.sourceMessageId,
      taskId: operation.taskId ?? undefined,
      threadId: operation.threadId ?? undefined,
      topicId: operation.topicId ?? undefined,
      trigger: operation.trigger ?? undefined,
      userId: operation.userId,
    },
    principal: {
      actor: {
        shareVisitor: scope?.visitor && {
          shareId: scope.visitor.shareId,
          visitorUserId: scope.visitor.userId,
        },
      },
    },
    status: operation.status === 'abandoned' ? 'error' : operation.status,
    stepCount: stepCount ?? 0,
    timeLimit,
    usage: operation.usage ?? undefined,
  } as unknown as AgentState;
}

/**
 * The state the previous engine would hold at this point, as far as the actions
 * after a run read it. Everything comes from rows Go committed.
 */
export async function turnState(
  db: LobeChatDatabase,
  operation: HostOperation,
  scope: TurnScope,
  finalMessageId?: string,
): Promise<AgentState> {
  const messages = await readMessages(db, operation, scope);
  const last = messages.findLast((message) => message.role === 'assistant')?.id;
  return {
    ...operationState(operation, scope),
    messages,
    metadata: { assistantMessageId: finalMessageId || last },
    pendingToolsCalling: isAgentOperationInFlight(operation.status)
      ? await readWaitingCalls(db, last)
      : undefined,
  } as AgentState;
}
