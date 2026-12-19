import { canConfigureHarness, getGatewayServerConfig } from '@/helpers/gatewayMode';
import { useUserStore } from '@/store/user';
import { labPreferSelectors } from '@/store/user/selectors';

/** The preference affects only the visibility of the edit controls. */
export const useHarnessSettings = (agentId: string | undefined) => {
  const show = useUserStore(labPreferSelectors.showHarnessSettings);
  return show && canConfigureHarness(getGatewayServerConfig(), agentId);
};
