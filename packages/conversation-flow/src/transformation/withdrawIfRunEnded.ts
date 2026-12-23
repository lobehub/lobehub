import type { ILobeAgentRuntimeErrorType, ToolIntervention } from '@lobechat/types';

/**
 * A card still `pending` under a turn the platform abandoned (watchdog, dead
 * device process) has no run left to receive its answer. Shown as pending, it
 * fails every submit and hides the chat input, so the user cannot even send a
 * new message. Fold it as withdrawn, the state Stop would have left. The server
 * withdraws such cards itself now; this covers rows written before it did.
 */
const ABANDONED_RUN_ERROR: ILobeAgentRuntimeErrorType = 'OperationInactivityTimeout';

export const withdrawIfRunEnded = (
  intervention: ToolIntervention | undefined,
  turnError: { type?: unknown } | null | undefined,
): ToolIntervention | undefined =>
  intervention?.status === 'pending' && turnError?.type === ABANDONED_RUN_ERROR
    ? { ...intervention, rejectedReason: 'session_ended', status: 'aborted' }
    : intervention;
