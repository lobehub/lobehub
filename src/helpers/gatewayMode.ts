import { getServerConfigStoreState } from '@/store/serverConfig';

export const getGatewayServerConfig = () =>
  (typeof window !== 'undefined'
    ? window.global_serverConfigStore?.getState()?.serverConfig
    : undefined) ?? getServerConfigStoreState()?.serverConfig;

/** Gateway transport is selected by the deployment for all ordinary agents. */
export const resolveGatewayModeEnabled = (): boolean => {
  const config = getGatewayServerConfig();
  return Boolean(config?.agentGatewayUrl && config.enableGatewayMode);
};

/** Deployment config is loaded at startup. Existing UI consumers may pass their agent ID. */
export const useIsGatewayModeEnabled: (agentId?: string) => boolean = resolveGatewayModeEnabled;
