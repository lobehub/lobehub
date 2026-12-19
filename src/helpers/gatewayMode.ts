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

/**
 * Existing topics only follow their own binding. The rollout list advertises
 * which agents create go-v1 topics for this user, never a client override.
 * A bound topic must go through server admission even during a gateway outage.
 */
export const routesThroughGo = (
  config: GatewayConfig | undefined,
  agentId: string | undefined,
  topicId: string | null | undefined,
  harness: AgentHarness | undefined,
): boolean => {
  if (topicId) return harness === 'go-v1';

  return !!agentId && !!config?.goAgentGatewayAgentIds?.includes(agentId);
};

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
