import type { GatewayClient, ToolCallRequestMessage } from '@lobechat/device-gateway-client';
import { assertFileGrant } from '@lobechat/local-file-shell/file';
import { executeDeviceOperation } from '@lobechat/local-file-shell/shell';

import type { McpCallHandler, ToolCallHandler, ToolCallResult } from './gatewayConnectionHandlers';
import { runGatewayMcpCall } from './gatewayMcpCall';

/** Check the discriminator before choosing a runtime. No fallback to a
 * same-named local API is allowed for an unnegotiated device skill. */
export function dispatchGatewayTool(
  request: ToolCallRequestMessage,
  client: GatewayClient,
  toolCallHandler: ToolCallHandler | null,
  mcpCallHandler: McpCallHandler | null,
): Promise<ToolCallResult> {
  const { operationId, toolCall } = request;
  const { apiName, arguments: argsStr, identifier, params, type } = toolCall;
  return executeDeviceOperation({ apiName, operationId }, async () => {
    if (identifier === 'lobe-device-skill') {
      if (
        !client.handlesLoopSkills ||
        !toolCallHandler ||
        !operationId ||
        (type ?? 'tool') !== 'tool' ||
        apiName !== 'runCommand'
      )
        throw new Error('Unsupported device skill.');
      let input: Record<string, unknown>;
      try {
        input = JSON.parse(argsStr);
      } catch {
        throw new Error('Invalid device skill.');
      }
      return toolCallHandler(identifier, apiName, input);
    }
    if (type === 'mcp') {
      // Tunneled stdio MCP call: route to the local MCP client (spawns the
      // stdio server). Routing is driven by the explicit `type` discriminator,
      // not by sniffing the payload — the builtin local-system tool switch
      // keys on `apiName` and has no MCP server context.
      const mcpCall = { apiName, arguments: argsStr, identifier, params };
      return runGatewayMcpCall(mcpCallHandler, client, mcpCall);
    } else {
      if (!toolCallHandler) {
        throw new Error('No tool call handler configured');
      }
      const args = JSON.parse(argsStr);
      if (client.handlesFileVersions) assertFileGrant(apiName, args);
      return toolCallHandler(identifier, apiName, args);
    }
  });
}
