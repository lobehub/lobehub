import type { AgentRunInitRequest } from '@lobechat/types';
import { RequestTrigger } from '@lobechat/types';

export interface DeferInitInput {
  /** Runs started without auto-start are stepped by their caller, not the queue. */
  autoStart: boolean;
  /**
   * Set for every caller that is not the plain composer (bots, group members, sub-agents, ...).
   * A client's LLM executor declaration is not one: the init never reads it.
   */
  hasOrchestration: boolean;
  queueRuntimeEnabled: boolean;
  request: AgentRunInitRequest;
  trigger?: string;
}

/**
 * Only a plain chat send may skip the init on the send path.
 *
 * Everything else needs what the init produces before it returns: an approval
 * resume dispatches against a prepared state, a fixed or required device has to
 * fail synchronously rather than after the caller was told the message was
 * sent, and an inline runtime has no step-0 worker to hand the init to.
 */
export const shouldDeferOperationInit = ({
  autoStart,
  hasOrchestration,
  queueRuntimeEnabled,
  request,
  trigger,
}: DeferInitInput): boolean =>
  queueRuntimeEnabled &&
  autoStart &&
  !hasOrchestration &&
  trigger === RequestTrigger.Chat &&
  !request.resume &&
  !request.resumeApproval &&
  !request.resumeApprovals?.length &&
  !request.resumeFromHistory &&
  !request.resumeToolResult &&
  !request.isFixedDeviceTarget &&
  !request.requireDevice;
