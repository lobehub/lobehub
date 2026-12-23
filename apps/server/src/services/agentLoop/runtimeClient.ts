import { Code, ConnectError, createClient } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-node';

import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { ViewService } from '@/server/modules/AgentLoop/proto/control_pb';
import { DispatchService } from '@/server/modules/AgentLoop/proto/dispatch_pb';
import { ContextService } from '@/server/modules/AgentLoop/proto/loop_pb';
import { ExecutionService } from '@/server/modules/AgentLoop/proto/recovery_pb';
import { TraceService } from '@/server/modules/AgentLoop/proto/trace_pb';

/** The time a group of calls may take together. Parallel calls count once. */
export type CallBudget = { active?: number; leftMs: number; sinceMs?: number };

async function within<T>(budget: CallBudget, call: () => Promise<T>): Promise<T> {
  budget.active = (budget.active ?? 0) + 1;
  if (budget.active === 1) budget.sinceMs = performance.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    const leftMs = budget.leftMs - (performance.now() - budget.sinceMs!);
    const expired = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new ConnectError('Execution service is too slow', Code.Unavailable)),
        Math.max(0, leftMs),
      );
    });
    return await Promise.race([call(), expired]);
  } finally {
    clearTimeout(timer);
    if (--budget.active === 0) budget.leftMs -= performance.now() - budget.sinceMs!;
  }
}

function connect(deployment: LoopDeployment, budget?: CallBudget) {
  return createConnectTransport({
    baseUrl: deployment.LOOP_WORKER_URL,
    defaultTimeoutMs: 5000,
    httpVersion: '1.1',
    interceptors: [
      (next) => async (request) => {
        request.header.set('Authorization', 'Bearer ' + deployment.LOOP_SERVICE_TOKEN);
        return budget ? within(budget, () => next(request)) : next(request);
      },
    ],
    readMaxBytes: 17 * 1024 * 1024,
    useBinaryFormat: true,
  });
}

export function runtimeClient(deployment: LoopDeployment, budget?: CallBudget) {
  const transport = connect(deployment, budget);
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
