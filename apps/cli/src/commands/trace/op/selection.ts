import { isOperationId, type StepSnapshot } from '@lobechat/agent-tracing';

import { getTrpcClient } from '../../../api/client';

/**
 * Explicit Go operation IDs are lookups by their current authorization.
 * A denied, missing or incomplete step must not be replaced with a cached
 * archive, or trigger a signed download of another trace publication.
 */
export async function loadTraceSelection(
  target: string | undefined,
  query: { stepIndex: number; compareTo?: number } | undefined,
): Promise<StepSnapshot[] | undefined> {
  if (!target?.startsWith('op_go_') || !isOperationId(target) || !query) return;
  const client = await getTrpcClient();
  const { data } = await client.agentTrace.getTraceStep.query({ operationId: target, ...query });
  if (
    data.operationId !== target ||
    data.step?.stepIndex !== query.stepIndex ||
    (query.compareTo !== undefined && data.comparison?.stepIndex !== query.compareTo)
  ) {
    throw new Error('Unexpected step in trace publication.');
  }
  return query.compareTo === undefined || !data.comparison
    ? [data.step]
    : [data.step, data.comparison];
}
