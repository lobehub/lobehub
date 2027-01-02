import { type Operation, type OperationType, type QueuedMessage } from './types';

/**
 * Chat Operation State
 * Unified state for all async operations
 */
export interface ChatOperationState {
  /**
   * Follow-ups a run has read whose message has not reached the conversation
   * here yet. The queue and the conversation are told by different channels, so
   * without these the follow-up is in neither for a moment.
   * key: contextKey (messageMapKey)
   */
  landingSteers: Record<string, QueuedMessage[]>;

  /**
   * Message to operation mapping (for automatic context retrieval)
   * key: messageId, value: operationId
   */
  messageOperationMap: Record<string, string>;

  /**
   * All operations map, key is operationId
   */
  operations: Record<string, Operation>;

  /**
   * Operations indexed by agent/topic
   * key: messageMapKey(agentId, topicId), value: operationId[]
   */
  operationsByContext: Record<string, string[]>;

  /**
   * Operations indexed by message
   * key: messageId, value: operationId[]
   */
  operationsByMessage: Record<string, string[]>;

  /**
   * Operations indexed by type (for fast querying)
   * key: OperationType, value: operationId[]
   */
  operationsByType: Record<OperationType, string[]>;

  /**
   * Message queue per conversation context.
   * key: contextKey (messageMapKey), value: queued messages
   * Messages are consumed either by the running step loop (injection)
   * or by triggering a new sendMessage when no operation is running.
   */
  queuedMessages: Record<string, QueuedMessage[]>;

  /**
   * Queued messages a "Send now" is stopping the run for, as they were when it
   * was asked for: they leave the queue one by one while the run stops.
   * key: contextKey (messageMapKey)
   */
  sendingNow: Record<string, QueuedMessage[]>;
}

export const initialOperationState: ChatOperationState = {
  landingSteers: {},
  messageOperationMap: {},
  operations: {},
  operationsByContext: {},
  operationsByMessage: {},
  operationsByType: {} as Record<OperationType, string[]>,
  queuedMessages: {},
  sendingNow: {},
};
