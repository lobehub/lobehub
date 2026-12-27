import { useAgentStore } from '@/store/agent';
import { useUserStore } from '@/store/user';
import { authSelectors } from '@/store/user/selectors';

/**
 * Re-reads the agent's config each time a settings page opens. The main sync lives in the
 * agent layout, which stays mounted between the chat and the settings, so a change made
 * elsewhere (`lh agent edit`, another device) would otherwise show only after the window
 * regains focus or the page reloads. The page keeps showing the config it has meanwhile.
 */
export const useRefreshConfigOnOpen = () => {
  const isLogin = useUserStore(authSelectors.isLogin);
  const agentId = useAgentStore((s) => s.activeAgentId ?? '');
  const useHydrateAgentConfig = useAgentStore((s) => s.useHydrateAgentConfig);

  useHydrateAgentConfig(isLogin, agentId);
};
