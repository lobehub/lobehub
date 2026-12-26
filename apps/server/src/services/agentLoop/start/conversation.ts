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
  return messagesBefore({ ...state, messages: await readConversation(deps, state) });
}

/** Without the row the turn answers in. The engine adds it when it is filled. */
export const messagesBefore = ({ messages, origin }: AgentState) =>
  messages.filter(({ id }) => !id || id !== origin?.assistantMessageId);
