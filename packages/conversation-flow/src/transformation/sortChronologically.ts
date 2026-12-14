import type { Message } from '../types';
import { toTime } from '../utils/timestamp';

/**
 * Sort flat-list nodes by `createdAt`, never filing a node above its parent.
 * Rows carry times from different clocks (an optimistic user row the client's,
 * server rows the server's), so a reply can be stamped before the question it
 * answers; a plain time sort then shows the answer above the question. A node
 * whose parent is in the list sorts no earlier than that parent, and equal keys
 * keep traversal order, which already emits a parent before its children.
 */
export const sortChronologically = (flatList: Message[]): Message[] => {
  const sortTime = new Map<string, number>();
  const keyed = flatList.map((node, index) => {
    const parentId =
      node.parentId ?? (node.extra as { parentMessageId?: string } | undefined)?.parentMessageId;
    const parentTime = parentId ? sortTime.get(parentId) : undefined;
    const ownTime = toTime(node.createdAt);
    const time = parentTime !== undefined && parentTime > ownTime ? parentTime : ownTime;
    sortTime.set(node.id, time);
    return { index, node, time };
  });

  keyed.sort((first, second) => first.time - second.time || first.index - second.index);

  return keyed.map(({ node }) => node);
};
