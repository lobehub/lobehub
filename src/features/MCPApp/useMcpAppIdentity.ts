import { isGoOperation } from '@/helpers/topicHarness';
import { useChatStore } from '@/store/chat';
import { dbMessageSelectors } from '@/store/chat/selectors';
import { useToolStore } from '@/store/tool';
import { toolSelectors } from '@/store/tool/selectors';

import { connectorForTool } from './connectorForTool';

export const useMcpAppIdentity = (identifier: string, agentId?: string) =>
  useToolStore((s) => {
    const connector = connectorForTool(identifier, agentId)(s);
    const plugin = toolSelectors.getMetaById(identifier)(s);
    return [
      connector?.name || plugin?.title || identifier,
      plugin?.avatar || 'MCP_AVATAR',
    ] as const;
  });

export interface McpAppInvocationSource {
  assistantMessageId: string;
  operationId: string;
  toolCallId: string;
}

/**
 * The model invocation whose result rendered this view. A view-initiated tool
 * call uses it as its conversation anchor; without the stored assistant row it
 * runs without interactive elicitation rather than guessing an identity.
 */
export const useMcpAppInvocationSource = (
  messageId: string | undefined,
  toolCallId: string,
): McpAppInvocationSource | undefined =>
  useChatStore((s) => {
    const toolMessage = messageId ? dbMessageSelectors.getDbMessageById(messageId)(s) : undefined;
    const assistant = toolMessage?.parentId
      ? dbMessageSelectors.getDbMessageById(toolMessage.parentId)(s)
      : undefined;
    const operationId = assistant?.metadata?.operationId;
    if (
      !toolMessage ||
      toolMessage.role !== 'tool' ||
      toolMessage.tool_call_id !== toolCallId ||
      !assistant ||
      assistant.role !== 'assistant' ||
      typeof operationId !== 'string' ||
      !operationId
    )
      return undefined;
    const clientSteps = s.operations[operationId]?.metadata?.mcpClientSteps as
      Record<string, { operationId?: unknown }> | undefined;
    const bindingOperationId = clientSteps?.[toolMessage.id]?.operationId;
    const persistedOperationId =
      toolMessage.pluginState?.mcpInvocationOperationId ??
      toolMessage.pluginState?.mcpClientStepOperationId;
    const durableOperationId =
      typeof persistedOperationId === 'string' && persistedOperationId
        ? persistedOperationId
        : bindingOperationId;
    const serverOperationId = s.operations[operationId]?.metadata?.serverOperationId;
    // A bare op_nanoid is the browser-local client runtime id and is not a
    // durable server anchor. Current server and client MCP rows carry the
    // explicit mcpInvocationOperationId above; without one, omit elicitation
    // rather than attaching an identity the server must reject. The server names
    // the turns of the Go engine, whose tools leave no such anchor.
    const browserLocalOperationId = operationId.startsWith('op_') && !isGoOperation(operationId);
    if (
      browserLocalOperationId &&
      typeof durableOperationId !== 'string' &&
      typeof serverOperationId !== 'string'
    )
      return undefined;
    return {
      assistantMessageId: assistant.id,
      operationId:
        typeof durableOperationId === 'string'
          ? durableOperationId
          : typeof serverOperationId === 'string'
            ? serverOperationId
            : operationId,
      toolCallId,
    };
  });
