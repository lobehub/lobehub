import type { ConnectionStatus } from '@lobechat/agent-gateway-client';
import type { AgentHarness, ExecAgentResult } from '@lobechat/types';
import { nanoid } from 'nanoid';

import { getGatewayServerConfig, operationGatewayUrl } from '@/helpers/gatewayMode';
import { createLoopClient } from '@/services/agentLoop';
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
export const refreshOperationTicket = async (
  topicId: string,
  agentShareId?: string,
  engine: AgentHarness = 'legacy',
  operationId?: string,
) => {
  const refreshed: { engine?: AgentHarness; token: string; scope?: string; operationId?: string } =
    agentShareId
      ? await shareChatService.refreshGatewayToken(agentShareId, topicId)
      : await aiAgentService.refreshGatewayToken(topicId);
  if ((refreshed.engine ?? 'legacy') !== engine) {
    throw new Error('[Gateway] The running operation changed engines');
  }
  if (operationId && refreshed.operationId && operationId !== refreshed.operationId) {
    throw new Error('[Gateway] A newer operation owns this topic');
  }
  return { token: refreshed.token, observer: refreshed.scope === 'workspace' };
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
  run?: Pick<ExecAgentResult, 'engine' | 'turnId' | 'generation'>,
  share?: { agentShareId?: string; topicId: string },
): Promise<void> => {
  if (share?.agentShareId && params.operationId) {
    await shareChatService
      .interruptTask(share.agentShareId, share.topicId, params.operationId)
      .catch((err) => console.error('[Gateway] share interruptTask failed:', err));
    return;
  }
  if (run?.engine === 'go-v1' && run.turnId) {
    await createLoopClient().command(run.turnId, {
      commandId: nanoid(),
      generation: run.generation,
      kind: 'stop',
    });
    return;
  }
  const result = await aiAgentService.interruptTask(params);
  const cancellationConfirmed = result.deviceCancellationConfirmed ?? result.success;

  if (!cancellationConfirmed) {
    throw new Error(
      `Gateway operation ${params.operationId ?? 'unknown'} cancellation unconfirmed`,
    );
  }
};

const GATEWAY_CONNECT_WAIT_MS = 5000;

/** Resolve once the connection reads `connected`, or after a bounded wait. */
export const waitForGatewayConnected = async (
  readStatus: () => ConnectionStatus | undefined,
): Promise<boolean> => {
  const deadline = Date.now() + GATEWAY_CONNECT_WAIT_MS;
  while (readStatus() !== 'connected' && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return readStatus() === 'connected';
};
