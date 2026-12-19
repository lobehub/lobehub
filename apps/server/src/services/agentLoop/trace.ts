import type { ConnectRouter } from '@connectrpc/connect';

import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { TraceService } from '@/server/modules/AgentLoop/proto/trace_pb';
import { FileS3 } from '@/server/modules/S3';

import { drainArchives } from './traceArchive/export';
import { appendTrace, sealTrace } from './traceArchive/store';

export function registerLoopTrace(
  router: ConnectRouter,
  db: LobeChatDatabase,
  deployment: LoopDeployment,
) {
  router.service(TraceService, {
    append: (request) => appendTrace(db, deployment, new FileS3(), request),
    seal: (request) => sealTrace(db, deployment, request),
  });
}

export function drainLoopTraces(db: LobeChatDatabase, deployment: LoopDeployment) {
  return drainArchives(db, deployment.LOOP_DEPLOYMENT_ID);
}
