import type { UIChatMessage } from '@lobechat/types';

import { LOADING_FLAT } from '@/const/message';

/**
 * An optimistic assistant row that never received any output: its content is
 * still the `LOADING_FLAT` placeholder and it carries no tool calls or
 * reasoning. Only the assistant side ever holds the placeholder, so a user
 * (or system / tool) message whose text happens to be `...` is real content.
 */
export const isLoadingPlaceholder = (message: UIChatMessage): boolean =>
  message.role === 'assistant' &&
  message.content === LOADING_FLAT &&
  !message.tools?.length &&
  !message.reasoning?.content;

/**
 * Drops loading placeholders from an export and re-points any message whose
 * `parentId` named a dropped one to that placeholder's own parent, so every
 * `parentId` left in the export still resolves.
 */
export const excludeLoadingPlaceholders = (messages: UIChatMessage[]): UIChatMessage[] => {
  const droppedParents = new Map<string, string | undefined>();
  for (const message of messages) {
    if (isLoadingPlaceholder(message)) droppedParents.set(message.id, message.parentId);
  }
  if (droppedParents.size === 0) return messages;

  const resolveParent = (parentId: string | undefined) => {
    const seen = new Set<string>();
    let current = parentId;
    while (current && droppedParents.has(current) && !seen.has(current)) {
      seen.add(current);
      current = droppedParents.get(current);
    }
    return current;
  };

  return messages
    .filter((message) => !droppedParents.has(message.id))
    .map((message) => {
      if (!message.parentId || !droppedParents.has(message.parentId)) return message;
      return { ...message, parentId: resolveParent(message.parentId) };
    });
};
