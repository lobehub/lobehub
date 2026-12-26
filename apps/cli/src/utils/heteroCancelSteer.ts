import { cancelClaudeCodeQueuedMessage } from '@lobechat/heterogeneous-agents/spawn';

import { type HeteroControlHandler, registerHeteroControlHandler } from './heteroControl';

export const HETERO_CANCEL_STEER_COMMAND = 'cancel_steer';

export const cancelSteerHandler: HeteroControlHandler = async ({
  params,
  sendControlRequest,
  signal,
}) => {
  const messageId = (params as { messageId?: unknown } | null)?.messageId;
  if (typeof messageId !== 'string' || !messageId)
    throw new Error('cancel_steer needs a messageId');

  return {
    cancelled: await cancelClaudeCodeQueuedMessage(sendControlRequest, messageId, { signal }),
  };
};

registerHeteroControlHandler(HETERO_CANCEL_STEER_COMMAND, cancelSteerHandler);
