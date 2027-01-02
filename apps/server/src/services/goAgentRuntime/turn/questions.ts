import type { McpElicitationResponse } from '@lobechat/mcp-elicitation/types';
import { SignalStatus } from '@lobechat/proto/agent-runtime/signal';
import type { PendingMcpElicitation } from '@lobechat/types';
import { and, eq, inArray, isNull, notInArray } from 'drizzle-orm';

import { agentOperations, messagePlugins, messages } from '@/database/schemas';
import { goOperation } from '@/database/utils/operationSource';
import type { HostKey } from '@/server/services/redis/agentRuntimeHost';

import { keptQuestion, readAnswers } from '../host/question';
import { openOwnTurn, type TurnCaller, visitorOf } from './access';
import { isTurn } from './identity';
import type { TurnServices } from './services';
import { readView } from './view';

const separator = '|';

/** Whether a question of the user's MCP servers was asked by a turn of the Go engine. */
export const isTurnQuestion = (itemId: string) => isTurn(itemId.split(separator, 1)[0]);

/** The questions the turns of this branch wait for, as the previous engine lists them. */
export async function listQuestions(
  { db, stores, view }: Pick<TurnServices, 'db' | 'stores' | 'view'>,
  { userId, workspaceId }: TurnCaller,
  { threadId, topicId }: { threadId?: string | null; topicId: string },
): Promise<PendingMcpElicitation[]> {
  const turns = await db
    .select({ id: agentOperations.id, metadata: agentOperations.metadata })
    .from(agentOperations)
    .where(
      and(
        eq(agentOperations.topicId, topicId),
        threadId ? eq(agentOperations.threadId, threadId) : isNull(agentOperations.threadId),
        eq(agentOperations.userId, userId),
        workspaceId
          ? eq(agentOperations.workspaceId, workspaceId)
          : isNull(agentOperations.workspaceId),
        goOperation(),
        notInArray(agentOperations.status, ['abandoned', 'done', 'error', 'interrupted']),
      ),
    );
  const open = await Promise.all(
    turns
      .filter((turn) => !visitorOf(turn))
      .map(async (turn) => {
        const calls = (await readView(view, turn.id))?.openCalls ?? [];
        const store = stores.storeOf(turn);
        return calls
          .filter(({ kind }) => kind === 'tool_input_required')
          .map((call) => ({ ...call, store, turnId: turn.id }));
      }),
  );
  const calls = open.flat();
  if (!calls.length) return [];

  const rows = await db
    .select({
      apiName: messagePlugins.apiName,
      assistantMessageId: messages.parentId,
      id: messages.id,
      identifier: messagePlugins.identifier,
      toolCallId: messagePlugins.toolCallId,
    })
    .from(messages)
    .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
    .where(
      and(
        inArray(
          messages.id,
          calls.map(({ toolMessageId }) => toolMessageId),
        ),
        eq(messages.userId, userId),
      ),
    );
  const pending = await Promise.all(
    calls.map(async ({ dispatchId, store, toolMessageId, turnId }) => {
      const row = rows.find(({ id }) => id === toolMessageId);
      const question = await keptQuestion(store, dispatchId);
      if (!row?.toolCallId || !row.assistantMessageId || !question) return [];
      if ((await store.get(answeredKey(question.id))) !== null) return [];
      return [
        {
          apiName: question.apiName,
          assistantMessageId: row.assistantMessageId,
          batchId: question.id,
          deadline: question.deadlineMs,
          id: [turnId, dispatchId, question.id].join(separator),
          identifier: question.identifier,
          operationId: turnId,
          requests: question.requests as PendingMcpElicitation['requests'],
          resolving: false,
          serverName: question.serverName,
          toolCallId: row.toolCallId,
          toolMessageId,
        },
      ];
    }),
  );
  return pending.flat();
}

const answeredKey = (questionId: string): HostKey => `tool:answered-question:${questionId}`;

/** Hands the user's answer to the call. Repeating the same resolution changes nothing. */
export async function answerQuestion(
  { db, signal, stores }: Pick<TurnServices, 'db' | 'signal' | 'stores'>,
  caller: TurnCaller,
  {
    itemId,
    resolutionRequestId,
    responses,
  }: {
    itemId: string;
    resolutionRequestId: string;
    responses: Record<string, McpElicitationResponse>;
  },
): Promise<{ state: 'resolved' }> {
  const [turnId, dispatchId, questionId] = itemId.split(separator);
  const store = stores.storeOf(await openOwnTurn(db, turnId, caller));
  // By now the call may have asked its next question.
  if ((await store.get(answeredKey(questionId))) === resolutionRequestId)
    return { state: 'resolved' };
  const question = await keptQuestion(store, dispatchId);
  if (question?.id !== questionId) throw new Error('MCP elicitation was replaced by a newer round');
  const answerJson = JSON.stringify(responses);
  readAnswers(question.requests, answerJson);
  const answer = await signal({
    actorId: caller.userId,
    kind: { case: 'toolInput', value: { answerJson, dispatchId } },
    signalId: `input:${resolutionRequestId}`,
    turnId,
  });
  if (answer?.status !== SignalStatus.ACCEPTED && answer?.status !== SignalStatus.DUPLICATE)
    throw new Error('MCP elicitation is no longer pending');
  await store.set(answeredKey(questionId), resolutionRequestId, question.deadlineMs - Date.now());
  return { state: 'resolved' };
}
