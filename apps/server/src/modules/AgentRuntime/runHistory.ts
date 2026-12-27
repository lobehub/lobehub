import type { AgentState } from '@lobechat/agent-runtime';
import { type FlatMessage, hasDetachedBranch, parseRunHistory } from '@lobechat/conversation-flow';
import type { UIChatMessage } from '@lobechat/types';

/** What tells a run's own rows apart from the rest of the conversation. Fixed for its lifetime. */
export interface RunIdentity {
  /** The placeholder the run was started with. It carries no operation id until it is claimed. */
  assistantMessageId?: string;
  /**
   * Set for a group member's run, see `RunPosition.memberSince`: when its
   * operation was created, for reads its placeholder is missing from.
   */
  memberSince?: string;
  operationId?: string;
}

export const getRunIdentity = (
  state: Pick<AgentState, 'createdAt' | 'operationId' | 'origin'>,
): RunIdentity => ({
  assistantMessageId: state.origin?.assistantMessageId,
  memberSince: state.origin?.lineage?.orchestrationRole === 'member' ? state.createdAt : undefined,
  operationId: state.operationId,
});

/**
 * The rows the run is made of: the assistant steps it wrote and the messages that
 * joined it after one of them. Tool results come with their step.
 */
export const findRunRowIds = (
  messages: UIChatMessage[],
  { assistantMessageId, operationId }: RunIdentity,
): string[] => {
  const ids = new Set<string>();
  for (const { id, metadata, role } of messages) {
    if (role !== 'assistant') continue;
    if ((operationId && metadata?.operationId === operationId) || id === assistantMessageId)
      ids.add(id);
  }
  for (const { id, metadata, parentId, role } of messages) {
    if (role !== 'user' || !metadata?.steer) continue;
    // A message steered in before `steerOperationId` was recorded is known by its place.
    if (
      (operationId && metadata.steerOperationId === operationId) ||
      (parentId && ids.has(parentId))
    )
      ids.add(id);
  }
  return [...ids];
};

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
