import { createClient } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-node';

import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { TurnService } from '@/server/modules/AgentLoop/proto/turn_pb';

/** LobeHub Server -> Go. */
export const turnClient = (deployment: LoopDeployment) =>
  createClient(
    TurnService,
    createConnectTransport({
      baseUrl: deployment.LOOP_WORKER_URL,
      defaultTimeoutMs: 5000,
      httpVersion: '1.1',
      interceptors: [
        (next) => (request) => {
          request.header.set('Authorization', `Bearer ${deployment.LOOP_SERVICE_TOKEN}`);
          return next(request);
        },
      ],
      readMaxBytes: 17 * 1024 * 1024,
      useBinaryFormat: true,
    }),
  );
