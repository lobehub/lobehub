import type { AgentHarness, GlobalServerConfig } from '@lobechat/types';

/** Whether this deployment has the new engine. An older server does not know the field. */
export const hasGoEngine = (
  config: Pick<GlobalServerConfig, 'goAgentGatewayUrl'> | undefined,
): boolean => !!config?.goAgentGatewayUrl;

/**
 * Existing topics never inherit a later change to the agent's default. That default can be saved
 * where the new engine is not deployed: a new topic starts on the previous one there.
 */
export const routesThroughGo = (
  config: Parameters<typeof hasGoEngine>[0],
  topicId: string | null | undefined,
  harness: AgentHarness | undefined,
  newTopicHarness: AgentHarness | undefined,
): boolean => (topicId ? harness === 'go-v1' : hasGoEngine(config) && newTopicHarness === 'go-v1');
