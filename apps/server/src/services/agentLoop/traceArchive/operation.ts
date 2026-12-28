import { shouldUseAgentS3Tracing } from '@/server/services/agentRuntime/snapshotStore';

import { archiveRoot } from '../traceDestination';

/** The columns that say where the trace of an operation is. */
export interface TracedOperation {
  completedAt: Date | null;
  id: string;
  metadata?: unknown;
  traceS3Key: string | null;
  userId: string;
  workspaceId: string | null;
}

export const traceRoot = ({ id, userId, workspaceId }: TracedOperation) =>
  archiveRoot(JSON.stringify([workspaceId ?? null, userId]), id);

/**
 * Where Go writes the finished trace, like the previous engine did. Go names
 * the place as soon as the turn waits or ends, before anything is there.
 */
export function snapshotKey({ id, traceS3Key }: Pick<TracedOperation, 'id' | 'traceS3Key'>) {
  const match = /^agent-traces\/([\w-]+)\/[\w-]+\/([\w-]+)\.json\.zst$/.exec(traceS3Key ?? '');
  if (match && match[1] !== 'v1' && match[1] !== '_partial' && match[2] === id) return match[0];
}

/** Whether Go was asked to record the turn, as far as the database knows. */
export function isRecorded(
  operation: Pick<TracedOperation, 'completedAt' | 'id' | 'metadata' | 'traceS3Key'>,
) {
  const loop = (operation.metadata as { loop?: { tracePolicy?: unknown } } | null)?.loop;
  if (loop?.tracePolicy === 'off') return false;
  if (snapshotKey(operation)) return true;
  if (operation.completedAt) return false;
  return loop?.tracePolicy === 'full' || shouldUseAgentS3Tracing();
}
