import { createMediaFileRef, createMediaLocalRef } from '@lobechat/const/mediaRef';
import type { ChatImageItem } from '@lobechat/types';

export interface ImageRefMessage {
  id: string;
  imageList?: ChatImageItem[];
  role?: string;
}

export interface ImageRefCandidate {
  index: number;
  item: ChatImageItem;
  localRef: string;
  messageId: string;
  ref: string;
  role?: string;
}

export const buildImageRefCandidates = (messages: ImageRefMessage[]): ImageRefCandidate[] =>
  messages.flatMap((message) =>
    (message.imageList ?? []).map((item, index) => ({
      index,
      item,
      localRef: createMediaLocalRef('image', index),
      messageId: message.id,
      ref: createMediaFileRef({ index, messageId: message.id, type: 'image' }),
      role: message.role,
    })),
  );

/**
 * Find the user message that owns the `image_N` shorthand for a tool call.
 *
 * Tool calls are triggered by assistant/tool messages, so `triggerMessageId`
 * itself is not the user message whose attachment is being referenced. Walk
 * back to the nearest user message at or before the trigger; when the trigger
 * message is not in the active list, fall back to the last user message.
 */
export const resolveCurrentUserMessageId = (
  messages: ImageRefMessage[],
  triggerMessageId?: string,
): string | undefined => {
  if (triggerMessageId) {
    const triggerIndex = messages.findIndex((message) => message.id === triggerMessageId);
    if (triggerIndex !== -1) {
      for (let i = triggerIndex; i >= 0; i--) {
        if (messages[i]?.role === 'user') return messages[i].id;
      }
      return;
    }
  }

  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === 'user') return messages[i].id;
  }
};

export const matchImageRef = ({
  currentMessageId,
  messages,
  ref,
}: {
  currentMessageId?: string;
  messages: ImageRefMessage[];
  ref: string;
}): ImageRefCandidate | undefined => {
  const candidates = buildImageRefCandidates(messages);
  const exactMatch = candidates.find((candidate) => candidate.ref === ref);
  if (exactMatch) return exactMatch;

  if (!currentMessageId) return;

  return candidates.find(
    (candidate) =>
      candidate.messageId === currentMessageId &&
      candidate.role === 'user' &&
      candidate.localRef === ref,
  );
};
