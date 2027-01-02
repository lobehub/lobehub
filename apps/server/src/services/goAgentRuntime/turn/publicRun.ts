import type { ChatToolPayload } from '@lobechat/types';
import { and, asc, eq, sql } from 'drizzle-orm';

import { messagePlugins, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';
import { readGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';

import { type HostOperation, isEnded } from '../host/operation';
import { openAsk } from '../start/ask';
import { acceptedTurn } from '../start/launch';
import { findTurn } from './access';

/** The calls a turn asks a person about, and the messages that hold them. */
export async function heldCalls(
  db: LobeChatDatabase,
  { id, topicId, userId }: Pick<HostOperation, 'id' | 'topicId' | 'userId'>,
): Promise<{ call: ChatToolPayload; messageId: string }[]> {
  if (!topicId) return [];
  const rows = await db
    .select({
      apiName: messagePlugins.apiName,
      arguments: messagePlugins.arguments,
      callId: messagePlugins.toolCallId,
      identifier: messagePlugins.identifier,
      messageId: messages.id,
      type: messagePlugins.type,
    })
    .from(messages)
    .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
    .where(
      and(
        eq(messages.topicId, topicId),
        eq(messages.userId, userId),
        sql`${messages.metadata} ->> 'operationId' = ${id}`,
        sql`${messagePlugins.intervention} ->> 'status' = 'pending'`,
        notTrashed(messages.isDeleted),
      ),
    )
    .orderBy(asc(messages.createdAt), asc(messages.id));
  return rows.map(({ callId, messageId, ...tool }) => ({
    call: { ...tool, id: callId } as ChatToolPayload,
    messageId,
  }));
}

/**
 * What a turn runs under besides its agent, for an answer that has to leave it as it is. The answer
 * is a request of its own, and one that says nothing of these asks for the defaults.
 */
export async function requestOfTurn(operation: HostOperation) {
  const sealed = acceptedTurn(operation)?.ask;
  const deployment = readGoAgentRuntimeDeployment();
  // Only the deployment that took the turn can read this. Without one the previous engine goes on
  // with the answer, and asks about every call rather than about none.
  if (!sealed || !deployment)
    return { userInterventionConfig: { allowList: [], approvalMode: 'allow-list' as const } };
  const { params } = await openAsk(deployment, operation.id, sealed);
  const { additionalContexts, userInterventionConfig } = params;
  return { additionalContexts, userInterventionConfig };
}

const takenWithinMs = 20_000;
const lookMs = 100;

/** The engine accepts what is asked of a turn before the turn has done it. */
const until = async (isDone: () => Promise<boolean>) => {
  const latest = Date.now() + takenWithinMs;
  while (Date.now() < latest && !(await isDone()))
    await new Promise((resolve) => setTimeout(resolve, lookMs));
};

/** Waits until a turn that waited for a person, and was stopped, is stored as ended. */
export const untilStopped = (db: LobeChatDatabase, turnId: string) =>
  until(async () => isEnded(await findTurn(db, turnId)));

/**
 * Waits until the turn stored the decision about a call. Whoever read the turn before that would
 * find it waiting for the same decision.
 */
export const untilDecided = (db: LobeChatDatabase, toolMessageId: string) =>
  until(async () => {
    const [row] = await db
      .select({ status: sql<string | null>`${messagePlugins.intervention} ->> 'status'` })
      .from(messagePlugins)
      .where(eq(messagePlugins.id, toolMessageId));
    return row?.status !== 'pending';
  });
