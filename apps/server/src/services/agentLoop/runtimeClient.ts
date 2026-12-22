import { createClient } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-node';

import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { ViewService } from '@/server/modules/AgentLoop/proto/control_pb';
import { DispatchService } from '@/server/modules/AgentLoop/proto/dispatch_pb';
import { ContextService } from '@/server/modules/AgentLoop/proto/loop_pb';
import { ExecutionService } from '@/server/modules/AgentLoop/proto/recovery_pb';
import { TraceService } from '@/server/modules/AgentLoop/proto/trace_pb';

function connect(deployment: LoopDeployment) {
  return createConnectTransport({
    baseUrl: deployment.LOOP_WORKER_URL,
    defaultTimeoutMs: 5000,
    httpVersion: '1.1',
    interceptors: [
      (next) => async (request) => {
        request.header.set('Authorization', 'Bearer ' + deployment.LOOP_SERVICE_TOKEN);
        return next(request);
      },
    ],
    readMaxBytes: 17 * 1024 * 1024,
    useBinaryFormat: true,
  });
}

export function runtimeClient(deployment: LoopDeployment) {
  const transport = connect(deployment);
  return {
    dispatch: createClient(DispatchService, transport),
    execution: createClient(ExecutionService, transport),
    trace: createClient(TraceService, transport),
  };
}
export const viewService = (deployment: LoopDeployment) =>
  createClient(ViewService, connect(deployment));
export const contextService = (deployment: LoopDeployment) =>
  createClient(ContextService, connect(deployment));
