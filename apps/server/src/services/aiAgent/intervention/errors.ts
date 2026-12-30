/**
 * Why {@link InterventionController.stopPendingApproval} refused a stop.
 *
 * - `not_parked_owner`: the operation is gone, belongs to another topic, or is
 *   no longer parked on an approval (it was continued, stopped or expired).
 * - `tool_message_not_found`: a requested tool message does not exist.
 * - `not_tool_message`: a requested id is not a `role='tool'` message.
 * - `topic_mismatch`: a requested tool message belongs to another topic.
 * - `not_in_batch`: a requested tool row is not in the requested sealed batch.
 * - `incomplete_batch`: the request does not cover the whole sealed batch.
 * - `unsettled_batch_members`: the operation was already interrupted while its
 *   batch rows are still unanswered.
 */
export type StopPendingApprovalRejectionReason =
  | 'incomplete_batch'
  | 'not_in_batch'
  | 'not_parked_owner'
  | 'not_tool_message'
  | 'topic_mismatch'
  | 'tool_message_not_found'
  | 'unsettled_batch_members';

/**
 * A stop of a parked approval batch was refused because of the request or the
 * current state of the run, before anything was written. Routers map it to a
 * 4xx by `reason`; it is never a server fault.
 */
export class StopPendingApprovalRejectedError extends Error {
  readonly reason: StopPendingApprovalRejectionReason;

  constructor(reason: StopPendingApprovalRejectionReason, message: string) {
    super(message);
    this.name = 'StopPendingApprovalRejectedError';
    this.reason = reason;
  }
}

/**
 * After an intervention continuation was scheduled, the topic it should anchor
 * on is held by another run (a foreign running operation or reservation). The
 * continuation is not promoted over it; the caller sees a state conflict.
 */
export class InterventionContinuationTopicConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InterventionContinuationTopicConflictError';
  }
}
