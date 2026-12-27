import type { AgentState } from '../types';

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

interface StoredRow {
  id: string;
  metadata?: {
    operationId?: string | null;
    steer?: boolean;
    steerOperationId?: string | null;
  } | null;
  parentId?: string | null;
  role: string;
}

/**
 * The rows the run is made of: the assistant steps it wrote and the messages that
 * joined it after one of them. Tool results come with their step.
 *
 * Every read a run makes decides by this alone which user messages were said to it.
 * Any other one, whoever sent it, belongs to another turn of the conversation.
 */
export const findRunRowIds = (
  rows: readonly StoredRow[],
  { assistantMessageId, operationId }: Pick<RunIdentity, 'assistantMessageId' | 'operationId'>,
): string[] => {
  const ids = new Set<string>();
  for (const { id, metadata, role } of rows) {
    if (role !== 'assistant') continue;
    if ((operationId && metadata?.operationId === operationId) || id === assistantMessageId)
      ids.add(id);
  }
  for (const { id, metadata, parentId, role } of rows) {
    if (role !== 'user' || !metadata?.steer) continue;
    const { steerOperationId } = metadata;
    // Only a message stored before the field existed is known by its place. One that
    // names another run, or none (`null`), can still hang under this run's answer.
    const joined =
      steerOperationId === undefined
        ? !!parentId && ids.has(parentId)
        : !!operationId && steerOperationId === operationId;
    if (joined) ids.add(id);
  }
  return [...ids];
};
