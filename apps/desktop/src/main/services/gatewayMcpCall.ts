import type { GatewayMcpParams } from '@lobechat/device-gateway-client';
import {
  type ConnectionStatusSource,
  watchConnectionLoss,
} from '@lobechat/device-gateway-client/connectionLoss';

import type { McpCallHandler } from './gatewayConnectionHandlers';

/**
 * Run a tunneled MCP call the gateway delivered on `client`. Its result goes
 * back on that connection: once the connection is lost, questions the call is
 * still waiting on end with `cancel` (MCP elicitation).
 */
export async function runGatewayMcpCall(
  handler: McpCallHandler | null,
  client: ConnectionStatusSource,
  mcpCall: { apiName: string; arguments: string; identifier: string; params?: GatewayMcpParams },
) {
  if (!handler) throw new Error('No MCP call handler configured');
  const { params } = mcpCall;
  if (!params) throw new Error('MCP tool call missing connection params');
  const connection = watchConnectionLoss(client);
  try {
    return await handler({ ...mcpCall, params }, { cancelOn: connection.signal });
  } finally {
    connection.dispose();
  }
}
