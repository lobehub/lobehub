import type { AgentHarness } from '@lobechat/types';

import { createWorkspaceLambdaClient, lambdaClient } from '@/libs/trpc/client';

export interface GatewayUserToken {
  engine?: AgentHarness;
  gatewayUrl?: string;
  token: string;
}

/**
 * Mint the per-user JWT for the multiplexed Gateway WebSocket (v2, one socket per user). Not
 * bound to any operation: the mux client calls this before every connect attempt.
 *
 * Kept apart from `aiAgentService`, which carries the LLM relay and with it the model runtime and
 * the chat store: the realtime layer needs only this call.
 */
export const issueGatewayUserToken = async (
  engine?: AgentHarness,
  operationId?: string,
  workspaceId?: string | null,
): Promise<GatewayUserToken> => {
  if (engine === 'go-v1')
    return await (
      workspaceId === undefined ? lambdaClient : createWorkspaceLambdaClient(workspaceId)
    ).aiAgent.issueGatewayUserToken.query({ engine, operationId });
  return await lambdaClient.aiAgent.issueGatewayUserToken.query();
};
