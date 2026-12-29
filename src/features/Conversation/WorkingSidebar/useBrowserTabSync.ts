import { useEffect } from 'react';

import { takeSidebarTabChanges, useBrowserTabSyncStore } from '@/services/electron/browserTabs';

interface UseBrowserTabSyncOptions {
  /** The conversation's browser session (`topic:<topicId>`), also its open-tabs key. */
  baseSessionId: string;
  enabled: boolean;
  updateOpenedTabs: (updater: (tabs: string[]) => string[]) => void;
}

/**
 * Adopt the browser tabs opened or closed outside the sidebar — by the agent,
 * or by a page opening a new window — into this conversation's open tabs. A
 * background run's tabs wait in the store until its conversation is shown.
 */
export const useBrowserTabSync = ({
  baseSessionId,
  enabled,
  updateOpenedTabs,
}: UseBrowserTabSyncOptions) => {
  const pending = useBrowserTabSyncStore((s) => s.pending[baseSessionId]);

  useEffect(() => {
    if (!enabled || !pending) return;
    const changes = takeSidebarTabChanges(baseSessionId);
    if (!changes) return;

    const closed = new Set(changes.closed);
    updateOpenedTabs((current) => {
      const kept = current.filter((tab) => !closed.has(tab));
      return [...kept, ...changes.opened.filter((tab) => !kept.includes(tab))];
    });
  }, [baseSessionId, enabled, pending, updateOpenedTabs]);
};
