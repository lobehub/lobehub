import type { ServiceImpl } from '@connectrpc/connect';

import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import type { HostService } from '@/server/modules/AgentLoop/proto/host_pb';
import { createHostStore, type HostStore } from '@/server/services/redis/loopHost';
import { hostStream } from '@/server/utils/loopHostObservation';

import { turnClient } from '../turn/client';
import { type HostDependencies, hostDependencies } from './dependencies';
import { ToolHost } from './toolHost';
import { TurnEvents } from './turnEvents';

/** Images and device results come and go in one message. */
export const hostMessageBytes = 64 * 1024 * 1024;

export function createHostService(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  { children, followUps, refreshMaterials }: HostDependencies = hostDependencies(db),
  store: HostStore = createHostStore(deployment.LOOP_DEPLOYMENT_ID),
): ServiceImpl<typeof HostService> {
  const { attachTrace, signal } = turnClient(deployment);
  const common = { db, signal: (request: Parameters<typeof signal>[0]) => signal(request), store };
  const tools = new ToolHost({ ...common, children, deployment, refreshMaterials });
  const events = new TurnEvents({
    ...common,
    attachTrace: (request) => attachTrace(request),
    cancelTools: (dispatchIds) => tools.cancel(dispatchIds),
    followUps,
  });
  return {
    executeTool: (request, { signal }) => hostStream('tool.stream', tools.execute(request, signal)),
    onTurnEvent: async (event) => {
      await events.handle(event);
      return {};
    },
  };
}

const services = new WeakMap<LobeChatDatabase, Map<string, ServiceImpl<typeof HostService>>>();

/** Requests of one process share it: a repeated call has to find the running one. */
export function hostService(db: LobeChatDatabase, deployment: LoopDeployment) {
  const known = services.get(db) ?? new Map<string, ServiceImpl<typeof HostService>>();
  services.set(db, known);
  const key = JSON.stringify(deployment);
  const service = known.get(key) ?? createHostService(db, deployment);
  known.set(key, service);
  return service;
}
