import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';

/**
 * The runtime flag `advanced_security` (off by default) as the client sees it. `ready` is
 * false until the server config, and with it the user's flags, has loaded.
 */
export const useAdvancedSecurityFeature = () => {
  const ready = useServerConfigStore((s) => s.serverConfigInit);
  const enabled = useServerConfigStore(serverConfigSelectors.enableAdvancedSecurity);
  return { enabled: ready && enabled, ready };
};
