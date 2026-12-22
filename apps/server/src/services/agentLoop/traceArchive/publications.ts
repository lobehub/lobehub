import { Code, ConnectError } from '@connectrpc/connect';

import { requireLoopDeployment } from '@/server/modules/AgentLoop/configuration';
import type { TracePublications } from '@/server/modules/AgentLoop/proto/trace_pb';

import { runtimeClient } from '../runtimeClient';

export async function lookupTracePublications(input: {
  deploymentId: string;
  operationIds: string[];
  cursor: string;
  limit: number;
  feed: boolean;
}): Promise<TracePublications> {
  const config = requireLoopDeployment();
  if (config.LOOP_DEPLOYMENT_ID !== input.deploymentId)
    throw new ConnectError('Wrong deployment', Code.PermissionDenied);
  const { operationIds, cursor, limit, feed } = input;
  if (!feed && !operationIds.length)
    return runtimeClient(config).trace.lookup({ feed: false, operationIds: [] });
  return runtimeClient(config).trace.lookup({ operationIds, cursor, limit, feed });
}
