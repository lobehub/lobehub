import type { UIChatMessage } from '@lobechat/types';

import type { QueuedMessage } from './types';

const SEPARATOR = '\n\n';

/**
 * The queued messages whose message is not in the conversation yet. Several
 * can be written as one message, their texts joined; each text in it stands
 * for one queued message only, so a repeated "continue" is not mistaken for
 * the one before it.
 */
export const findUnwritten = (
  queued: QueuedMessage[],
  messages: UIChatMessage[] | undefined,
): QueuedMessage[] => {
  if (!messages?.length || queued.length === 0) return queued;

  const ids = new Set(messages.map((message) => message.id));
  /** What is left of a written message's text once the queued ones it stands for are taken out. */
  const left = new Map<string, string>();
  // Written under the queued message's own id: it stands for that one only,
  // whatever order the two are looked at in.
  for (const item of queued) if (ids.has(item.id)) left.set(item.id, SEPARATOR);

  return queued.filter((item) => {
    if (ids.has(item.id)) return false;

    const anchor = item.queuedAfterMessageId
      ? messages.findLastIndex((message) => message.id === item.queuedAfterMessageId)
      : -1;
    const text = `${SEPARATOR}${item.content.trim()}${SEPARATOR}`;
    for (let index = messages.length - 1; index > anchor; index -= 1) {
      const message = messages[index];
      if (message.role !== 'user') continue;
      // Without its anchor (paged out, or restored from the server) only the time tells.
      if (anchor === -1 && message.createdAt < item.createdAt) continue;

      const rest = left.get(message.id) ?? `${SEPARATOR}${message.content.trim()}${SEPARATOR}`;
      const at = rest.indexOf(text);
      if (at === -1) continue;
      left.set(message.id, rest.slice(0, at) + SEPARATOR + rest.slice(at + text.length));
      return false;
    }
    return true;
  });
};
