import type { ChatToolPayload } from '@lobechat/types';
import { and, asc, eq, sql } from 'drizzle-orm';

import { messagePlugins, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';
import { requireGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';

import type { HostOperation } from '../host/operation';
import { openAsk } from '../start/ask';
import { acceptedTurn } from '../start/launch';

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
  if (!sealed) return {};
  const { params } = await openAsk(requireGoAgentRuntimeDeployment(), operation.id, sealed);
  const { additionalContexts, userInterventionConfig } = params;
  return { additionalContexts, userInterventionConfig };
}

const takenWithinMs = 20_000;
const lookMs = 100;

/**
 * Waits until the turn stored the decision about a call. The engine accepts it before that, and
 * whoever read the turn meanwhile would find it waiting as before.
 */
export async function untilDecided(db: LobeChatDatabase, toolMessageId: string) {
  const until = Date.now() + takenWithinMs;
  while (Date.now() < until) {
    const [row] = await db
      .select({ status: sql<string | null>`${messagePlugins.intervention} ->> 'status'` })
      .from(messagePlugins)
      .where(eq(messagePlugins.id, toolMessageId));
    if (row?.status !== 'pending') return;
    await new Promise((resolve) => setTimeout(resolve, lookMs));
  }
}
