import { lambdaClient } from '@/libs/trpc/client';

interface RemoteHeteroResolution {
  actionType: 'submit' | 'skip' | 'cancel';
  operationId: string;
  payload?: Record<string, unknown>;
  resolutionRequestId: string;
  toolCallId: string;
}

/**
 * Publish a question answer to a remote (gateway / device) Claude Code or
 * Codex run.
 */
export const submitRemoteHeteroIntervention = ({
  actionType,
  operationId,
  payload,
  resolutionRequestId,
  toolCallId,
}: RemoteHeteroResolution) => {
  const resolution =
    actionType === 'submit'
      ? { operationId, resolutionRequestId, result: payload ?? {}, toolCallId }
      : {
          cancelReason: 'user_cancelled' as const,
          cancelled: true,
          operationId,
          resolutionRequestId,
          toolCallId,
        };

  return lambdaClient.aiAgent.submitHeteroIntervention.mutate(resolution);
};
