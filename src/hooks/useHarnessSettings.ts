import { canConfigureHarness } from '@/helpers/gatewayMode';
import { useServerConfigStore } from '@/store/serverConfig';
import { useUserStore } from '@/store/user';
import { labPreferSelectors } from '@/store/user/selectors';

/** The preference affects only the visibility of the edit controls. */
export const useHarnessSettings = (agentId: string | undefined) => {
  const show = useUserStore(labPreferSelectors.showHarnessSettings);
  return useServerConfigStore((s) => show && canConfigureHarness(s.serverConfig, agentId));
};
