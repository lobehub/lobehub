import { type AgentState, hasNonPersistedMessage } from '@lobechat/agent-runtime';

import type { MessageModel } from '@/database/models/message';
import type { LobeChatDatabase } from '@/database/type';
import {
  queryMessagesFromDB,
  refreshMessagesFromDB,
} from '@/server/services/agentRuntime/AgentRuntimeService/messages';

interface ConversationDeps {
  db: LobeChatDatabase;
  messageModel: MessageModel;
  userId: string;
}

/** The conversation as the previous engine reads it before each of its steps. */
export const readConversation = (
  { db, messageModel, userId }: ConversationDeps,
  state: AgentState,
) =>
  refreshMessagesFromDB(
    {
      messageModel,
      queryMessagesFromDB: (from: AgentState) =>
        queryMessagesFromDB({ messageModel, serverDB: db, userId } as never, from),
    } as never,
    state,
  );

/**
 * Its first step does not use the messages the run was created with: an answer
 * and its tools are one message there. A message that is not stored, such as
 * the instruction to a member of a group, would be lost by that.
 */
export async function hydrateConversation(deps: ConversationDeps, state: AgentState) {
  if (hasNonPersistedMessage(state.messages)) return;
  const messages = await readConversation(deps, state);
  if (messages.length > 0) state.messages = messages;
}

/**
 * The stored messages by themselves, for a conversation with one that is not. A
 * run goes on with its messages in memory then, until a step reads the rows.
 */
export async function storedMessages(deps: ConversationDeps, state: AgentState) {
  if (!hasNonPersistedMessage(state.messages)) return;
  // By themselves: beside the other one they would only be added to what is there.
  const alone = { ...state, messages: [] };
  return messagesBefore({ ...state, messages: await readConversation(deps, alone) });
}

/** A message of another member, and the ID of the one it stands behind. */
export interface Overheard {
  after?: string;
  message: AgentState['messages'][number];
}

/**
 * The previous engine started another run after a decision, which read the
 * conversation as of then: with its own steps, and with the members of the group
 * that finished while it waited. Returns what it reads, and what of that others
 * wrote since the turn began, which the engine does not have yet.
 */
export async function continueConversation(deps: ConversationDeps, state: AgentState) {
  const { assistantMessageId: _first, ...origin } = state.origin ?? {};
  const now = { ...state, createdAt: new Date().toISOString(), messages: [], origin };
  const messages = await readConversation(deps, now);
  // Only members answer beside each other, see `getRunIdentity`.
  if (origin.lineage?.orchestrationRole !== 'member') return { messages, overheard: [] };
  const known = await readConversation(deps, { ...state, messages: [] });
  const knownIds = new Set(known.map(({ id }) => id));
  const overheard: Overheard[] = messages.flatMap((message, index) =>
    knownIds.has(message.id) ? [] : [{ after: messages[index - 1]?.id, message }],
  );
  return { messages, overheard };
}

/** Without the row the turn answers in. The engine adds it when it is filled. */
export const messagesBefore = ({ messages, origin }: AgentState) =>
  messages.filter(({ id }) => !id || id !== origin?.assistantMessageId);
