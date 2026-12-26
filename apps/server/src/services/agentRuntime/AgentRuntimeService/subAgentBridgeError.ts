/**
 * Why a sub-agent's answer can never be delivered to its parent:
 * - `placeholder_gone`: the parent's placeholder tool message no longer exists
 *   in the run's scope (the run was interrupted and cleaned up, the message or
 *   its topic was deleted).
 * - `parent_ended`: the backfill failed and the parent run is over or its
 *   state has expired, so nothing is waiting for the answer any more.
 */
export type SubAgentBridgeUndeliverableReason = 'parent_ended' | 'placeholder_gone';

/**
 * Thrown by {@link completeSubAgentBridge} when a retry can never succeed, so
 * a queue-mode caller answers with a permanent failure instead of a 5xx that
 * QStash redelivers until it gives up.
 */
export class SubAgentBridgeUndeliverableError extends Error {
  readonly parentOperationId: string;
  readonly reason: SubAgentBridgeUndeliverableReason;
  readonly toolMessageId: string;

  constructor(
    reason: SubAgentBridgeUndeliverableReason,
    params: { parentOperationId: string; toolMessageId: string },
  ) {
    super(
      `Sub-agent bridge: result for tool message ${params.toolMessageId} (parent ${params.parentOperationId}) is undeliverable: ${reason}`,
    );
    this.name = 'SubAgentBridgeUndeliverableError';
    this.reason = reason;
    this.parentOperationId = params.parentOperationId;
    this.toolMessageId = params.toolMessageId;
  }
}
