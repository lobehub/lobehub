import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';
import { isMobileSurface } from '@/utils/mobileSurface';

/**
 * Whether this surface offers next message suggestions at all, before the
 * user's own switch: the rollout flag is on, and there is a Tab key to accept
 * one with (touch keyboards have none).
 */
export const useNextMessageSuggestionAvailable = () => {
  const enabled = useServerConfigStore(
    (s) => s.serverConfigInit && serverConfigSelectors.enableNextMessageSuggestion(s),
  );
  return enabled && !isMobileSurface();
};
