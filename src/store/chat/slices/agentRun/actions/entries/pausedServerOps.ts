import type { ConversationContext } from '@lobechat/types';

import { isGoOperation } from '@/helpers/topicHarness';
import { operationSelectors } from '@/store/chat/slices/operation/selectors';
import type { Operation } from '@/store/chat/slices/operation/types';
import type { ChatStore } from '@/store/chat/store';

/**
 * Whether an op's gateway stream is still open. In a group chat that is the
 * supervisor waiting on its members (e.g. a member parked on the approval
 * being resolved): it is not paused, it will stream the members' continuation
 * and its own closing, and retiring it would drop both from the screen.
 */
const isLiveGatewayOp = (op: Operation, get: () => ChatStore) => {
  const serverOperationId = op.metadata?.serverOperationId;
  if (!serverOperationId) return false;
  const status = get().gatewayConnections[serverOperationId]?.status;
  return !!status && status !== 'disconnected';
};

/**
 * Return running (non-aborting) `execServerAgentRuntime` ops in the given
 * context. Used only to snapshot paused ops before starting a resume op
 * so we can retire them if the server-side `agent_runtime_end` signal is
 * delayed or missing. In steady state with the coordinator fix active, this
 * returns an empty list by the time approve runs because the server already
 * completed the op.
 */
export const getRunningServerOps = (context: ConversationContext, get: () => ChatStore) => {
  const { agentId, groupId, scope, subAgentId, topicId, threadId } = context;
  if (!agentId) return [];
  const ops = operationSelectors.getOperationsByContext({
    agentId,
    groupId,
    scope,
    subAgentId,
    threadId: threadId ?? null,
    topicId: topicId ?? null,
  })(get());
  return ops.filter(
    (op) =>
      op.type === 'execServerAgentRuntime' &&
      op.status === 'running' &&
      !op.metadata?.isAborting &&
      !(groupId && isLiveGatewayOp(op, get)),
  );
};

/**
 * The ops a decision replaces with a resumed one. A go-v1 run takes the
 * decision in place and goes on under the same operation, so retiring it
 * would hide the rest of the reply.
 */
export const getPausedOpIds = (context: ConversationContext, get: () => ChatStore) =>
  getRunningServerOps(context, get)
    .filter((op) => !isGoOperation(op.metadata?.serverOperationId))
    .map((op) => op.id);
