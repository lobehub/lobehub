import { useEffect, useRef } from 'react';

import { useAgentStore } from '@/store/agent';
import { useUserStore } from '@/store/user';
import { authSelectors } from '@/store/user/selectors';

/**
 * Re-reads the agent's config each time a settings page opens. The main sync lives in the
 * agent layout, which stays mounted between the chat and the settings, so a change made
 * elsewhere (`lh agent edit`, another device) would otherwise show only after the window
 * regains focus or the page reloads. The page keeps showing the config it has meanwhile.
 *
 * The read is asked for explicitly: other views of this config dedupe their mount reads, and
 * SWR applies one view's window to every view of the same key.
 */
export const useRefreshConfigOnOpen = () => {
  const isLogin = useUserStore(authSelectors.isLogin);
  const agentId = useAgentStore((s) => s.activeAgentId ?? '');
  const useHydrateAgentConfig = useAgentStore((s) => s.useHydrateAgentConfig);

  const { revalidate } = useHydrateAgentConfig(isLogin, agentId);
  const latest = useRef(revalidate);
  latest.current = revalidate;
  const hasCopy = useAgentStore((s) => !!agentId && !!s.agentMap[agentId]);
  const ready = isLogin === true && hasCopy;

  // A copy not in memory yet is read by the sync's own mount read.
  useEffect(() => {
    if (ready) void latest.current();
  }, [agentId, ready]);
};
