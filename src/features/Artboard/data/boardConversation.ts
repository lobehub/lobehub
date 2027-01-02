import type { ArtboardItem } from '@lobechat/types';

import { artboardService } from '@/services/artboard';
import { useChatStore } from '@/store/chat';

export interface BoardConversation {
  agentId: string;
  topicId: string;
}

/** One message to the board's Agent; sending it again reuses the key, so it lands once. */
export interface BoardMessage {
  message: string;
  requestKey: string;
}

/**
 * `channel`: posted to the Channel the board's Agent answers in, where the person does not see it
 * arrive unless told. `sent`: accepted by the board's own conversation.
 */
export type BoardSendStatus = 'channel' | 'messageFailed' | 'noConversation' | 'sent';

export const newBoardMessage = (message: string): BoardMessage => ({
  message,
  requestKey: crypto.randomUUID(),
});

export const resolveBoardConversation = async (
  topicId: string | null,
): Promise<BoardConversation | null> => {
  if (!topicId) return null;
  const topic = await artboardService.getConversation(topicId);
  return topic?.agentId ? { agentId: topic.agentId, topicId } : null;
};

/**
 * Whether the board's conversation is an Agent's run for a Channel, posting there when it is. Only
 * the server knows; a failed post throws rather than falling back to the run's private topic.
 */
export const postToBoardChannel = async (
  artboard: Pick<ArtboardItem, 'id'>,
  { message, requestKey }: BoardMessage,
) => (await artboardService.postToChannel(artboard.id, message, requestKey)).posted;

export const sendToBoardConversation = async (
  artboard: Pick<ArtboardItem, 'id' | 'topicId'>,
  outgoing: BoardMessage,
): Promise<BoardSendStatus> => {
  if (!artboard.topicId) return 'noConversation';
  try {
    if (await postToBoardChannel(artboard, outgoing)) return 'channel';
  } catch (error) {
    console.error('[artboard:channel]', error);
    return 'messageFailed';
  }

  const context = await resolveBoardConversation(artboard.topicId);
  if (!context) return 'noConversation';
  let accepted = false;
  // sendMessage reports a failed send through the chat store and still resolves.
  await useChatStore.getState().sendMessage({
    context,
    inputEditor: null,
    message: outgoing.message,
    onMessageAccepted: () => {
      accepted = true;
    },
  });
  return accepted ? 'sent' : 'messageFailed';
};
