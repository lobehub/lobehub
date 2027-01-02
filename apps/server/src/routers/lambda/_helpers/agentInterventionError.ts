import { Code, ConnectError } from '@connectrpc/connect';
import { TRPCError } from '@trpc/server';

import { HumanApprovalAlreadyResolvedError } from '@/database/models/message';
import {
  InterventionContinuationTopicConflictError,
  StopPendingApprovalRejectedError,
  type StopPendingApprovalRejectionReason,
} from '@/server/services/aiAgent/intervention/errors';

/**
 * Contract failures raised while claiming an intervention, mapped to the tRPC
 * code the caller should see.
 *
 * A rejected resolution is a statement about the request, not a server fault,
 * so none of these may surface as a 500. The first group is thrown by
 * `AgentInterventionModel` in `@lobechat/database`; the rest are thrown by the
 * Cloud resolution service ahead of the model and are matched by name because
 * OSS cannot import them.
 */
const INTERVENTION_ERROR_CODES: Record<string, { code: TRPCError['code']; message: string }> = {
  AGENT_INTERVENTION_AMBIGUOUS_CALLBACK: {
    code: 'CONFLICT',
    message: 'The request changed since this card was rendered. Reload and try again.',
  },
  AGENT_INTERVENTION_CUSTOM_CONTEXT_MISSING: {
    code: 'BAD_REQUEST',
    message: 'This interaction is missing the context needed to resolve it.',
  },
  AGENT_INTERVENTION_DETAIL_REQUIRED: {
    code: 'BAD_REQUEST',
    message: 'This interaction is missing the context needed to resolve it.',
  },
  AGENT_INTERVENTION_IDENTITY_CONFLICT: {
    code: 'CONFLICT',
    message: 'This approval was already resolved by another request.',
  },
  AGENT_INTERVENTION_INVALID_ACTION: {
    code: 'BAD_REQUEST',
    message: 'This response does not match what the agent asked for.',
  },
  AGENT_INTERVENTION_INVALID_ANSWER_KEY: {
    code: 'BAD_REQUEST',
    message: 'This response does not match what the agent asked for.',
  },
  AGENT_INTERVENTION_INVALID_BATCH: {
    code: 'BAD_REQUEST',
    message: 'This approval request is no longer valid.',
  },
  AGENT_INTERVENTION_INVALID_EDIT: {
    code: 'BAD_REQUEST',
    message: 'This response does not match what the agent asked for.',
  },
  AGENT_INTERVENTION_INVALID_REQUEST_REVISION_HASH: {
    code: 'CONFLICT',
    message: 'The request changed since this card was rendered. Reload and try again.',
  },
  AGENT_INTERVENTION_INVALID_REVIEW_TOKEN_HASH: {
    code: 'BAD_REQUEST',
    message: 'This approval request is no longer valid.',
  },
  AGENT_INTERVENTION_INVALID_SELECTION: {
    code: 'BAD_REQUEST',
    message: 'This response does not match what the agent asked for.',
  },
  AGENT_INTERVENTION_INVALID_STOP_SCOPE: {
    code: 'BAD_REQUEST',
    message: 'This response does not match what the agent asked for.',
  },
  AGENT_INTERVENTION_REMEMBER_REQUIRES_ALLOW_LIST: {
    code: 'BAD_REQUEST',
    message: 'Remembering this approval is not available here.',
  },
  AGENT_INTERVENTION_REMEMBER_REQUIRES_SINGLE_ITEM: {
    code: 'BAD_REQUEST',
    message: 'Remembering this approval is not available here.',
  },
  AGENT_INTERVENTION_RESOLUTION_CONFLICT: {
    code: 'CONFLICT',
    message: 'This approval was already resolved by another request.',
  },
  AGENT_INTERVENTION_RESOLUTION_IDENTITY_MISMATCH: {
    code: 'CONFLICT',
    message: 'This approval was already resolved by another request.',
  },
  AGENT_INTERVENTION_RESOLUTION_REQUEST_REUSED: {
    code: 'CONFLICT',
    message: 'This approval was already resolved by another request.',
  },
  AGENT_INTERVENTION_REVIEW_STALE: {
    code: 'CONFLICT',
    message: 'The request changed since this card was rendered. Reload and try again.',
  },
  AGENT_INTERVENTION_REVIEW_UNAVAILABLE: {
    code: 'FORBIDDEN',
    message: 'This approval is not available to you.',
  },
  AGENT_INTERVENTION_SOURCE_TRANSITION_MISMATCH: {
    code: 'CONFLICT',
    message: 'This approval was already resolved by another request.',
  },
  AGENT_INTERVENTION_STALE_BATCH: {
    code: 'CONFLICT',
    message: 'The request changed since this card was rendered. Reload and try again.',
  },
  AGENT_INTERVENTION_UNSUPPORTED_DETAIL: {
    code: 'BAD_REQUEST',
    message: 'This interaction cannot be resolved from here.',
  },
};

/** The go-v1 engine refuses a decision by status alone. */
const GO_AGENT_RUNTIME_REFUSAL_CODES: Partial<
  Record<Code, { code: TRPCError['code']; message: string }>
> = {
  [Code.Aborted]: INTERVENTION_ERROR_CODES.AGENT_INTERVENTION_REVIEW_STALE,
  [Code.AlreadyExists]: INTERVENTION_ERROR_CODES.AGENT_INTERVENTION_RESOLUTION_CONFLICT,
  [Code.FailedPrecondition]: INTERVENTION_ERROR_CODES.AGENT_INTERVENTION_REVIEW_STALE,
  [Code.InvalidArgument]: INTERVENTION_ERROR_CODES.AGENT_INTERVENTION_INVALID_ACTION,
  [Code.NotFound]: { code: 'NOT_FOUND', message: 'This approval no longer exists.' },
  [Code.PermissionDenied]: INTERVENTION_ERROR_CODES.AGENT_INTERVENTION_REVIEW_UNAVAILABLE,
};

/**
 * Maps an intervention resolution failure to its public tRPC representation.
 *
 * Use when:
 * - A procedure claims an intervention on behalf of a Review / approval client
 *
 * Expects:
 * - An error caught from the resolution slot, including an existing tRPC error
 *
 * Returns:
 * - The original tRPC error, a contract-aware tRPC error retaining the original
 *   cause, or the error unchanged when it is not an intervention contract failure
 */
export const mapAgentInterventionTRPCError = (error: unknown): unknown => {
  if (error instanceof TRPCError) return error;
  if (!(error instanceof Error)) return error;

  const mapped =
    error instanceof ConnectError
      ? GO_AGENT_RUNTIME_REFUSAL_CODES[error.code]
      : INTERVENTION_ERROR_CODES[error.message];
  if (!mapped) return error;

  return new TRPCError({ cause: error, code: mapped.code, message: mapped.message });
};

const STALE_APPROVAL_MESSAGE =
  'The approval request changed since this card was rendered. Reload and try again.';
const RUN_NOT_PARKED_MESSAGE = 'This run is no longer waiting for approval. Reload and try again.';

const STOP_REJECTION_CODES: Record<
  StopPendingApprovalRejectionReason,
  { code: TRPCError['code']; message: string }
> = {
  incomplete_batch: { code: 'CONFLICT', message: STALE_APPROVAL_MESSAGE },
  not_in_batch: { code: 'CONFLICT', message: STALE_APPROVAL_MESSAGE },
  not_parked_owner: { code: 'CONFLICT', message: RUN_NOT_PARKED_MESSAGE },
  not_tool_message: {
    code: 'BAD_REQUEST',
    message: 'This stop request does not match the approval it targets.',
  },
  topic_mismatch: {
    code: 'BAD_REQUEST',
    message: 'This stop request does not match the approval it targets.',
  },
  tool_message_not_found: { code: 'NOT_FOUND', message: 'This approval no longer exists.' },
  unsettled_batch_members: { code: 'CONFLICT', message: RUN_NOT_PARKED_MESSAGE },
};

/**
 * Maps the server-side intervention state errors — a refused approval stop, an
 * approval answered by someone else first, a topic another run holds — to the
 * tRPC code the caller should see. They describe the run's current state, not
 * a server fault, so none may surface as a 500.
 *
 * Use when:
 * - A procedure stops a parked approval batch (`stopPendingApproval`)
 * - A claimed intervention is dispatched (`dispatchClaimedAgentIntervention`)
 *
 * Returns:
 * - A tRPC error retaining the original as `cause`, or the error unchanged
 *   when it is not one of these state errors (a real fault stays a 500)
 */
export const mapAgentInterventionStateTRPCError = (error: unknown): unknown => {
  if (error instanceof StopPendingApprovalRejectedError) {
    const mapped = STOP_REJECTION_CODES[error.reason];
    return new TRPCError({ cause: error, code: mapped.code, message: mapped.message });
  }
  if (error instanceof HumanApprovalAlreadyResolvedError) {
    return new TRPCError({
      cause: error,
      code: 'CONFLICT',
      message: 'This approval has already been resolved.',
    });
  }
  if (error instanceof InterventionContinuationTopicConflictError) {
    return new TRPCError({
      cause: error,
      code: 'CONFLICT',
      message: 'The conversation is busy with another run. Reload and try again.',
    });
  }
  return error;
};
