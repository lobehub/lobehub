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

/**
 * Tells the run meter how the operation stopped executing: parked, or ended.
 *
 * An operation parked on a person has ended as far as its row goes, but its
 * continuation carries the same run on, so it is reported as waiting rather
 * than finished. A failure must not cost the run its completion.
 */
export const reportRunMeterEnd = async (
  operationId: string,
  state: { error?: { type?: unknown } } | undefined,
  reason: string,
  { lost, userId }: { lost?: boolean; userId: string },
): Promise<void> => {
  if (reason === 'waiting_for_async_tool')
    return signalRunMeter({ operationId, state: 'delegating', userId });
  if (reason === 'waiting_for_human' || reason === 'waiting_for_client')
    return signalRunMeter({ operationId, state: 'waiting', userId });
  return endRunMeter({
    lost: lost || state?.error?.type === AgentRuntimeErrorType.OperationInactivityTimeout,
    operationId,
    reason,
    userId,
  });
};
