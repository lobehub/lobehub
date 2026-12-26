import type { ChatToolPayload } from '@lobechat/types';
import { AgentRuntimeErrorType } from '@lobechat/types';

import type { StartAgentRunMeterParams } from '@/business/server/agent-run/runMeter';
import type { RecordOperationStartParams } from '@/database/models/agentOperation';

import { endRunMeter, signalRunMeter } from '../runMeterReport';

/** The start row, and what only the run meter needs to know. */
export type OperationStartParams = RecordOperationStartParams & {
  /** The operation this one carries on after a person answered or approved. */
  continuesOperationId?: string;
};

/** What the run meter needs to know about an operation, read from its start row. */
export const toRunMeterStart = (
  params: OperationStartParams,
  { userId, workspaceId }: { userId: string; workspaceId?: string },
): StartAgentRunMeterParams => {
  const continuation = params.metadata?.agentInterventionContinuation as
    { sourceOperationId?: string } | undefined;

  return {
    agentId: params.agentId,
    continuesOperationId: params.continuesOperationId ?? continuation?.sourceOperationId,
    model: params.model,
    operationId: params.operationId,
    parentOperationId: params.parentOperationId,
    provider: params.provider,
    // Only a dispatched external agent's row carries its CLI configuration.
    runtime:
      params.metadata && 'heterogeneousRuntimeConfig' in params.metadata ? 'external' : 'server',
    taskId: params.taskId,
    topicId: params.topicId,
    trigger: params.trigger,
    userId,
    workspaceId,
  };
};

/** Function tools an API caller supplied and runs itself (`lobe-client-fn____<name>`). */
const CALLER_TOOL_IDENTIFIER = 'lobe-client-fn';

interface StoppedState {
  error?: { type?: unknown };
  pendingToolsCalling?: Pick<ChatToolPayload, 'identifier'>[];
}

/**
 * What an operation parked on deferred tools does meanwhile. It delegates to a
 * sub-agent or a background tool, whose time is the run's work. A tool the API
 * caller runs is not: the caller may answer in a second or in an hour. A batch
 * that has both waits until the caller has answered (`resumeParkedClientTools`
 * then reports the rest as delegated), and its sub-agents count for themselves.
 */
const parkedOnTools = (state: StoppedState | undefined) =>
  state?.pendingToolsCalling?.some((tool) => tool.identifier === CALLER_TOOL_IDENTIFIER)
    ? 'waiting'
    : 'delegating';

/**
 * Tells the run meter how the operation stopped executing: parked, or ended.
 *
 * An operation parked on a person has ended as far as its row goes, but its
 * continuation carries the same run on, so it is reported as waiting rather
 * than finished. A failure must not cost the run its completion.
 */
export const reportRunMeterEnd = async (
  operationId: string,
  state: StoppedState | undefined,
  reason: string,
  { lost, userId }: { lost?: boolean; userId: string },
): Promise<void> => {
  if (reason === 'waiting_for_async_tool')
    return signalRunMeter({ operationId, state: parkedOnTools(state), userId });
  if (reason === 'waiting_for_human' || reason === 'waiting_for_client')
    return signalRunMeter({ operationId, state: 'waiting', userId });
  return endRunMeter({
    lost: lost || state?.error?.type === AgentRuntimeErrorType.OperationInactivityTimeout,
    operationId,
    reason,
    userId,
  });
};
