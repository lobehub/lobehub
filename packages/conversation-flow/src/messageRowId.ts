import type { Message } from './types';

/**
 * `MessageModel.query` folds message groups into synthetic rows whose id is the group's
 * (`message_groups.id`), not a `messages` row. Such an id can never be written to
 * `messages.parent_id` — the foreign key only accepts `messages.id`.
 */
export const isMessageGroupNode = (message: Pick<Message, 'role'>): boolean =>
  message.role === 'compressedGroup' || message.role === 'compareGroup';

/**
 * The real `messages` row a node of a `MessageModel.query` list stands for when something
 * is parented off it: a compressed group continues after its last compressed member, a
 * compare group after its last column, and every other node is its own row.
 *
 * Every writer that derives a `parentId` from a query list goes through this, so a group
 * id never reaches `messages.parent_id`. Returns undefined when a group carries no member
 * to resolve to — the caller must then pick another anchor rather than fall back to the
 * group id.
 */
export const toMessageRowId = (message: Message): string | undefined => {
  if (message.role === 'compareGroup') {
    return (message as { children?: { id?: string }[] }).children?.at(-1)?.id || undefined;
  }
  if (message.role === 'compressedGroup') {
    return (message as { lastMessageId?: string }).lastMessageId || undefined;
  }
  return message.id;
};
