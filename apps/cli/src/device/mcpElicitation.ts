import type { McpProducerServer } from '@lobechat/device-mcp';

import { createLambdaClient } from '../api/client';

type ToolAuth = Parameters<typeof createLambdaClient>[0];

/**
 * Whether this device can show an MCP server's questions in the conversation:
 * that takes the server's `mcpElicitation` procedures, which accept the
 * signed-in user's token only (API keys are blocked from them, and a managed
 * device's token reaches the gateway only). Without it, the device's MCP
 * sessions declare no elicitation capability.
 */
export const canRelayMcpElicitation = (auth: ToolAuth | undefined): auth is ToolAuth =>
  auth?.tokenType === 'jwt';

/**
 * The server's `mcpElicitation` procedures as this device's login reaches them,
 * in the workspace the invocation belongs to.
 */
export const createCliMcpProducerServer = (
  auth: ToolAuth,
  workspaceId: string | undefined,
): McpProducerServer => {
  const lambda = createLambdaClient(auth, workspaceId);
  return {
    beginProducer: (input, signal) => lambda.mcpElicitation.beginProducer.mutate(input, { signal }),
    requestInput: (input, signal) => lambda.mcpElicitation.legacyRequest.mutate(input, { signal }),
  };
};
