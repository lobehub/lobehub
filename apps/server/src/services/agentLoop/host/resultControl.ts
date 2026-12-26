import type { SerializedAgentHook } from '@lobechat/types';

import type { MessageModel } from '@/database/models/message';
import { hookDispatcher } from '@/server/services/agentRuntime/hooks';
import {
  controlDeferredToolResult,
  type DeferredToolResultControlInput,
} from '@/server/services/agentRuntime/hooks/deferredToolResultControl';

import type { HostOperation } from './operation';
import { operationState } from './turnState';

/** A result that did not come from a running tool still passes the hook that may withhold it. */
export const controlResult = (
  messageModel: MessageModel,
  operation: HostOperation,
  input: DeferredToolResultControlInput,
) =>
  controlDeferredToolResult(
    {
      dispatcher: hookDispatcher,
      loadDurableHooks: async () => operation.metadata?._hooks as SerializedAgentHook[] | undefined,
      loadState: async (id) => (id === operation.id ? operationState(operation) : null),
      messageModel,
      userId: operation.userId,
      workspaceId: operation.workspaceId ?? undefined,
    },
    input,
  );
