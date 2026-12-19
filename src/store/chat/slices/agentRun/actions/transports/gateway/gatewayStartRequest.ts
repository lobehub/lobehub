import type { AgentHarness } from '@lobechat/types';

import { getGatewayServerConfig, operationGatewayUrl } from '@/helpers/gatewayMode';
import { aiAgentService } from '@/services/aiAgent';
import { shareChatService } from '@/services/shareChat';

export const requireOperationGateway = (engine?: AgentHarness, agentShareId?: string): string => {
  if (engine === 'go-v1' && agentShareId) throw new Error('Agent shares cannot use the Go gateway');
  const url = operationGatewayUrl(getGatewayServerConfig(), engine);
  if (!url) throw new Error(`[Gateway] No endpoint for ${engine ?? 'legacy'} operation`);
  return url;
};

/** A topic can change owners while a tab is suspended. Never send a new
 * engine's credentials to the previous run's socket. */
export const refreshOperationToken = async (
  topicId: string,
  agentShareId?: string,
  engine: AgentHarness = 'legacy',
): Promise<string> => {
  const refreshed: { engine?: AgentHarness; token: string } = agentShareId
    ? await shareChatService.refreshGatewayToken(agentShareId, topicId)
    : await aiAgentService.refreshGatewayToken(topicId);
  if ((refreshed.engine ?? 'legacy') !== engine) {
    throw new Error('[Gateway] The running operation changed engines');
  }
  return refreshed.token;
};

/**
 * Interrupts a gateway operation and rejects when its physical shutdown is unconfirmed.
 *
 * Device confirmation is authoritative for local heterogeneous agents because
 * their server runtime may already be absent while the native process still
 * needs to release its writer. Other runtimes fall back to the service result.
 */
export const interruptGatewayTaskOrThrow = async (
  params: Parameters<typeof aiAgentService.interruptTask>[0],
): Promise<void> => {
  const result = await aiAgentService.interruptTask(params);
  const cancellationConfirmed = result.deviceCancellationConfirmed ?? result.success;

  if (!cancellationConfirmed) {
    throw new Error(
      `Gateway operation ${params.operationId ?? 'unknown'} cancellation unconfirmed`,
    );
  }
};
