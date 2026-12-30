import type { CompressionGroupMetadata, UIChatMessage } from '@lobechat/types';

const isCompressedGroup = (message: UIChatMessage) => message.role === 'compressedGroup';

/**
 * A thread page also lists the main-conversation rows it branched from. A
 * thread's group must not be hoisted above one of those: it would land above
 * the inherited context and the branch divider. So the search stops at a user
 * message from another conversation. A group whose `threadId` is unknown
 * (legacy groups mixing both) keeps the plain last-user anchor.
 */
const findAnchorIndex = (messages: UIChatMessage[], group: UIChatMessage) => {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role !== 'user') continue;

    const crossesConversation =
      group.threadId !== undefined && (message.threadId ?? null) !== (group.threadId ?? null);

    return crossesConversation ? -1 : i;
  }

  return -1;
};

/**
 * `createdAt` is typed as a number, but a live Gateway patch delivers ISO
 * strings and a tRPC reload delivers `Date`s, while the optimistic user message
 * keeps its number. Comparing mixed shapes directly is always `false`.
 */
const toEpochMs = (value: Date | number | string): number =>
  typeof value === 'number' ? value : new Date(value).getTime();

/**
 * A group created mid-turn (the running turn outgrew the context window) folds
 * that turn's own earlier steps, so its members are newer than the turn's
 * user message and the group already sits where its content belongs: below the
 * question. `compressedMessages` is the newest suffix of the members (older ones
 * are only listed in `compressedOmittedIds`), so its newest entry decides. A
 * pending group has no members yet and keeps the default hoist.
 */
const foldsAnchorTurn = (group: UIChatMessage, anchor: UIChatMessage) => {
  const anchorTime = toEpochMs(anchor.createdAt);
  if (Number.isNaN(anchorTime)) return false;

  return (group.compressedMessages ?? []).some(
    (member) => toEpochMs(member.createdAt) > anchorTime,
  );
};

/**
 * A compression group summarises the history *before* the turn that triggered
 * it, but the group is created while that turn is already running, so its
 * `createdAt` sorts it after the turn's user message. Rendered in that order the
 * summary card splits the question from its answer and reads like a reply of
 * its own.
 *
 * Place the group where its content belongs: directly above the user message
 * that follows the compressed history, so the answer stays attached to the
 * question. Groups that have no user message above them, are marked
 * `keepPosition`, or fold steps of the anchored turn itself keep their position.
 */
export const hoistCompressedGroups = (messages: UIChatMessage[]): UIChatMessage[] => {
  if (!messages.some(isCompressedGroup)) return messages;

  const result: UIChatMessage[] = [];

  for (const message of messages) {
    if (!isCompressedGroup(message)) {
      result.push(message);
      continue;
    }

    const keepPosition = (message.metadata as CompressionGroupMetadata | undefined)?.keepPosition;
    const anchor = keepPosition ? -1 : findAnchorIndex(result, message);

    if (anchor === -1 || foldsAnchorTurn(message, result[anchor])) {
      result.push(message);
    } else {
      result.splice(anchor, 0, message);
    }
  }

  return result;
};
