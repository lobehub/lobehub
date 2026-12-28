import type { ConnectionStatus } from '@lobechat/agent-gateway-client';

import { aiAgentService } from '@/services/aiAgent';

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
