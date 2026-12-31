import type { ChatToolPayload } from '@lobechat/types';
import type { SQL } from 'drizzle-orm';
import { and, eq, inArray, isNull, or } from 'drizzle-orm';

import { messagePlugins, messages } from '../../schemas';
import type { LobeChatDatabase } from '../../type';

/** The columns of a message that {@link findToolCompanions} reads. */
export interface ToolCompanionOwner {
  agentId: string | null;
  groupId: string | null;
  id: string;
  sessionId: string | null;
  tools: unknown;
  topicId: string | null;
}

type ConversationKey = Pick<ToolCompanionOwner, 'agentId' | 'groupId' | 'sessionId' | 'topicId'>;

const conversationOf = ({ agentId, groupId, sessionId, topicId }: ConversationKey) =>
  topicId ?? JSON.stringify([agentId, groupId, sessionId]);

/**
 * The tool results that go with the given messages when those are deleted, as
 * result id → the message that made the call.
 *
 * A `tool_call_id` comes from the provider and is not unique: Kimi numbers
 * calls per response (`search:0`), others reuse `call_0`. So a result counts
 * only in the conversation of its call and as a child of the calling message;
 * one without any parent (older rows) counts by the id alone. Matching the id
 * by itself deleted results of the owner's other conversations, and read the
 * rows of every account that has the same id.
 *
 * Call it before children are moved to another parent. `scope` is the caller's
 * ownership condition on `messages`.
 */
export const findToolCompanions = async (
  db: Pick<LobeChatDatabase, 'select'>,
  scope: SQL | undefined,
  owners: ToolCompanionOwner[],
): Promise<Map<string, string>> => {
  const calls = owners.flatMap((owner) =>
    ((owner.tools as ChatToolPayload[] | null) ?? []).flatMap(({ id }) =>
      id ? { owner, toolCallId: id } : [],
    ),
  );
  const companions = new Map<string, string>();
  if (calls.length === 0) return companions;

  const topicIds = [...new Set(calls.flatMap(({ owner }) => owner.topicId ?? []))];
  const results = await db
    .select({
      agentId: messages.agentId,
      groupId: messages.groupId,
      id: messages.id,
      parentId: messages.parentId,
      sessionId: messages.sessionId,
      toolCallId: messagePlugins.toolCallId,
      topicId: messages.topicId,
    })
    .from(messages)
    .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
    .where(
      and(
        scope,
        or(
          topicIds.length > 0 ? inArray(messages.topicId, topicIds) : undefined,
          calls.some(({ owner }) => !owner.topicId) ? isNull(messages.topicId) : undefined,
        ),
        inArray(messagePlugins.toolCallId, [...new Set(calls.map((call) => call.toolCallId))]),
      ),
    );

  for (const { owner, toolCallId } of calls) {
    for (const result of results) {
      if (result.toolCallId !== toolCallId || result.id === owner.id) continue;
      if (conversationOf(result) !== conversationOf(owner)) continue;
      if (result.parentId === owner.id || result.parentId === null)
        companions.set(result.id, owner.id);
    }
  }
  return companions;
};
