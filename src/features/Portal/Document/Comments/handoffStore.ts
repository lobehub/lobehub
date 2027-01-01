import type { DocumentCommentThread } from '@lobechat/types';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import { cacheScope } from '@/libs/replica';

interface HandoffState {
  /**
   * Root comments by identity and document that I wrote or answered beside a conversation and have not put
   * into its input: a comment by itself reaches people, never the agent.
   */
  handoff: Record<string, string[]>;
}

/** Kept on this device, so closing the panel or a reload does not lose track of them. */
export const useHandoffStore = create<HandoffState>()(
  persist((): HandoffState => ({ handoff: {} }), {
    name: 'LOBE_DOCUMENT_COMMENT_HANDOFF',
    storage: createJSONStorage(() => localStorage),
  }),
);

const NONE: string[] = [];

/** Apart by account and workspace: another person signed in here must not see what I left open. */
const keyOf = (documentId: string, scope: string) => `${scope}/${documentId}`;

export const handoffOf = (documentId: string, scope: string) => (s: HandoffState) =>
  s.handoff[keyOf(documentId, scope)] ?? NONE;

const write = (documentId: string, update: (ids: string[]) => string[]) =>
  useHandoffStore.setState((s) => {
    const scope = cacheScope.get();
    const key = keyOf(documentId, scope);
    const next = update(handoffOf(documentId, scope)(s));
    const { [key]: _, ...rest } = s.handoff;
    return { handoff: next.length > 0 ? { ...rest, [key]: next } : rest };
  });

export const handoffActions = {
  mark: (documentId: string, rootId: string) =>
    write(documentId, (ids) => (ids.includes(rootId) ? ids : [...ids, rootId])),
  unmark: (documentId: string, rootIds: string[]) =>
    write(documentId, (ids) => ids.filter((id) => !rootIds.includes(id))),
};

/**
 * The marked comments that still have something to hand over. One that is not among the loaded
 * threads counts until every thread is loaded: it may sit on a later page.
 */
export const remainingHandoff = (
  ids: string[],
  { allLoaded, threads }: { allLoaded: boolean; threads: DocumentCommentThread[] },
) => {
  const loaded = new Map(threads.map((thread) => [thread.root.id, thread]));
  return ids.filter((id) => {
    const thread = loaded.get(id);
    if (!thread) return !allLoaded;
    return !thread.root.deletedAt || thread.replyCount > 0;
  });
};
