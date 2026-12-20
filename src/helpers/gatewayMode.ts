import type { AgentHarness, GlobalServerConfig } from '@lobechat/types';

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

type GatewayConfig = Pick<
  GlobalServerConfig,
  'agentGatewayUrl' | 'goAgentGatewayAgentIds' | 'goAgentGatewayUrl'
>;

export const canConfigureHarness = (
  config: GatewayConfig | undefined,
  agentId: string | undefined,
): boolean =>
  !!agentId && !!config?.goAgentGatewayUrl && !!config.goAgentGatewayAgentIds?.includes(agentId);

export { routesThroughGo } from './topicHarness';

/** A live operation keeps its accepted owner across topic upgrades. */
export const operationGatewayUrl = (
  config: GatewayConfig | undefined,
  engine?: AgentHarness,
): string | undefined => {
  if (engine === 'go-v1') return config?.goAgentGatewayUrl;
  if (engine === undefined || engine === 'legacy') return config?.agentGatewayUrl;
  return undefined;
};

/** Deployment config is loaded at startup. Existing UI consumers may pass their agent ID. */
export const useIsGatewayModeEnabled: (agentId?: string) => boolean = resolveGatewayModeEnabled;
