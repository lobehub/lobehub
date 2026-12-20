import type { MuxOperationMeta } from '@lobechat/agent-gateway-client';

type Watcher = (meta: MuxOperationMeta, workspaceId?: string | null) => void;
const listeners = new Set<Watcher>();

/** Use lifecycle messages from an already open owner socket as invalidations.
 * A parked action never holds a connection, nor does a notice identify an
 * authorized successor. Only the host can resolve that from the previous turn. */
export function notifyLoopSuccessor(meta: MuxOperationMeta, workspaceId?: string | null) {
  for (const listener of listeners) listener(meta, workspaceId);
}

export function watchLoopSuccessors(
  branch: {
    agentId?: string | null;
    threadId?: string | null;
    topicId: string;
    workspaceId?: string | null;
  },
  hasAction: (id: string) => boolean,
  refresh: () => void,
) {
  const seen = new Map<string, number>();
  const listener: Watcher = (meta, workspaceId) => {
    const { originActionId: id, historyRev: rev } = meta;
    if (
      (workspaceId ?? null) !== (branch.workspaceId ?? null) ||
      meta.topicId !== branch.topicId ||
      (meta.agentId && meta.agentId !== branch.agentId) ||
      (meta.threadId && meta.threadId !== branch.threadId) ||
      !id ||
      typeof id !== 'string' ||
      typeof rev !== 'number' ||
      !Number.isSafeInteger(rev) ||
      rev <= (seen.get(id) ?? 0) ||
      !hasAction(id)
    )
      return;
    seen.set(id, rev);
    refresh();
  };

  listeners.add(listener);
  return () => listeners.delete(listener);
}
