import { findRunRowIds, type RunIdentity } from '@lobechat/agent-runtime';
import { type FlatMessage, hasDetachedBranch, parseRunHistory } from '@lobechat/conversation-flow';
import type { UIChatMessage } from '@lobechat/types';

export interface ReadRunHistoryOptions {
  /**
   * Parent links of the whole topic, compressed rows included
   * (`MessageModel.queryTopicMessageTree`). Called only when a compaction left
   * another branch behind.
   */
  loadTree?: () => Promise<{ id: string; parentId: string | null }[]>;
  threadId?: string | null;
}

const read = async (
  messages: UIChatMessage[],
  run: RunIdentity,
  { loadTree, threadId }: ReadRunHistoryOptions,
) => {
  // The placeholder is written right before the member's history is loaded and
  // shares the clock of the other members' rows; the operation starts later, on
  // the server's own clock.
  const placeholder = messages.find(({ id }) => id === run.assistantMessageId);
  const position = {
    memberSince: run.memberSince && (placeholder?.createdAt ?? run.memberSince),
    rowIds: findRunRowIds(messages, run),
    threadId,
  };
  const tree = loadTree && hasDetachedBranch(messages, position) ? await loadTree() : undefined;
  return parseRunHistory(messages, {
    ...position,
    parentIds: tree && new Map(tree.map(({ id, parentId }) => [id, parentId])),
  });
};

/**
 * Build the history a run's model reads from the stored rows. Every read that
 * ends up in `state.messages` goes through this or {@link selectRunRows}: plain
 * `parse()` follows the branch the UI shows, which a run must not depend on.
 */
export const readRunHistory = async (
  messages: UIChatMessage[],
  run: RunIdentity,
  options: ReadRunHistoryOptions = {},
): Promise<FlatMessage[]> => (await read(messages, run, options)).flatList;

/** The same selection for callers that keep the stored rows as they are. */
export const selectRunRows = async (
  messages: UIChatMessage[],
  run: RunIdentity,
  options: ReadRunHistoryOptions = {},
): Promise<UIChatMessage[]> => (await read(messages, run, options)).messages;
