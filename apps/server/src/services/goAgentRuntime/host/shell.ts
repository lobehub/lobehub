import type { ToolRunResult } from '@lobechat/agent-runtime';
import type { ExecuteToolRequest } from '@lobechat/proto/agent-runtime/host';

import { MessageModel } from '@/database/models/message';
import type { LobeChatDatabase } from '@/database/type';
import {
  type AsyncShellResultDeps,
  completeDeferredShell,
} from '@/server/services/agentRuntime/AgentRuntimeService/asyncShellResult';

import type { ShellWait } from './continuation';
import type { HostOperation } from './operation';
import { controlResult } from './resultControl';

/** What the previous engine writes when the device never reported back. */
export async function shellExpired(
  db: LobeChatDatabase,
  operation: HostOperation,
  { toolCallId, toolMessageId }: Pick<ExecuteToolRequest, 'toolCallId' | 'toolMessageId'>,
  state: ShellWait,
): Promise<ToolRunResult> {
  const model = new MessageModel(
    db,
    operation.userId,
    operation.workspaceId ?? undefined,
    undefined,
    {
      includeShareVisitor: true,
    },
  );
  let result: ToolRunResult | undefined;
  const messageModel: Partial<AsyncShellResultDeps['messageModel']> = {
    findMessagePlugin: (async () => ({
      id: toolMessageId,
      state,
    })) as unknown as MessageModel['findMessagePlugin'],
    updateToolMessage: (async (_id, { content, metadata, pluginError, pluginState }) => {
      result = {
        content: content ?? '',
        error: pluginError ?? undefined,
        executionTime: metadata?.toolExecutionTimeMs,
        state: pluginState,
        success: false,
      };
      return { applied: true, success: true };
    }) as MessageModel['updateToolMessage'],
  };
  await completeDeferredShell(
    {
      controlCompletedToolResult: (input) => controlResult(model, operation, input),
      findParkedToolMessageId: async () => toolMessageId,
      messageModel: messageModel as AsyncShellResultDeps['messageModel'],
      tryResumeParentFromAsyncTool: async () => true,
    },
    {
      operationId: operation.id,
      reason: 'timeout',
      result: { content: null, success: false, toolCallId },
    },
  );
  if (!result) throw new Error('The command cannot be ended');
  return result;
}
