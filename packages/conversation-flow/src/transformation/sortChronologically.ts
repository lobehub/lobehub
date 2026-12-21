import type { Message } from '../types';
import { toTime } from '../utils/timestamp';

/** Fields of a virtual node (group, compare, council, tasks) that nest the rows it absorbed. */
const NESTED_KEYS = ['callbacks', 'children', 'columns', 'council', 'members', 'tasks', 'tools'];

/**
 * Ids of every row a flat-list node stands for: its own, plus the rows a
 * virtual node absorbed (assistant steps, tool results, council members,
 * compare columns, tasks). A later node can name any of them as its parent.
 */
const collectRowIds = (value: unknown, ids: string[] = []): string[] => {
  if (Array.isArray(value)) {
    for (const item of value) collectRowIds(item, ids);
    return ids;
  }
  if (!value || typeof value !== 'object') return ids;

  const record = value as Record<string, unknown>;
  if (typeof record.id === 'string') ids.push(record.id);
  const result = record.result as { id?: unknown } | undefined;
  if (typeof result?.id === 'string') ids.push(result.id);
  for (const key of NESTED_KEYS) if (record[key]) collectRowIds(record[key], ids);

  return ids;
};

/**
 * Sort flat-list nodes by `createdAt`, never filing a node above its parent.
 * Rows carry times from different clocks (an optimistic user row the client's,
 * server rows the server's), so a reply can be stamped before the question it
 * answers; a plain time sort then shows the answer above the question. A node
 * whose parent is in the list sorts no earlier than that parent, and equal keys
 * keep traversal order, which already emits a parent before its children. A
 * parent absorbed into a group (a tool result a continuation hangs off) lends
 * the group's time.
 */
export const sortChronologically = (flatList: Message[]): Message[] => {
  const sortTime = new Map<string, number>();
  const keyed = flatList.map((node, index) => {
    const parentId =
      node.parentId ?? (node.extra as { parentMessageId?: string } | undefined)?.parentMessageId;
    const parentTime = parentId ? sortTime.get(parentId) : undefined;
    const ownTime = toTime(node.createdAt);
    const time = parentTime !== undefined && parentTime > ownTime ? parentTime : ownTime;
    for (const id of collectRowIds(node)) if (!sortTime.has(id)) sortTime.set(id, time);
    return { index, node, time };
  });

  keyed.sort((first, second) => first.time - second.time || first.index - second.index);

  return keyed.map(({ node }) => node);
};
