import type { ServiceImpl } from '@connectrpc/connect';
import type { HostService } from '@lobechat/proto/agent-runtime/host';

import type { LobeChatDatabase } from '@/database/type';
import {
  type GoAgentRuntimeDeployment,
  requireGoAgentRuntimeDeployment,
} from '@/server/modules/GoAgentRuntime/configuration';
import { createHostStores, type HostStores } from '@/server/services/redis/agentRuntimeHost';
import { hostStream } from '@/server/utils/agentRuntimeHostObservation';

import { turnClient } from '../turn/client';
import { type ChildResultServices, reportExternalChild } from './childResult';
import { type HostDependencies, hostDependencies } from './dependencies';
import { relayModelCall } from './modelRelay';
import { ToolHost } from './toolHost';
import { TurnEvents } from './turnEvents';

export function createHostService(
  db: LobeChatDatabase,
  deployment: GoAgentRuntimeDeployment,
  {
    children,
    followUps,
    lookAgain,
    mergeMaterials,
    refreshMaterials,
  }: HostDependencies = hostDependencies(db),
  stores: HostStores = createHostStores(deployment.AGENT_RUNTIME_DEPLOYMENT_ID),
): ServiceImpl<typeof HostService> {
  const { attachTrace, signal } = turnClient(deployment);
  const common = {
    db,
    deployment,
    refreshMaterials,
    signal: (request: Parameters<typeof signal>[0]) => signal(request),
    stores,
  };
  const tools = new ToolHost({ ...common, children, lookAgain, mergeMaterials });
  const events = new TurnEvents({
    ...common,
    attachTrace: (request) => attachTrace(request),
    cancelTools: (parent, dispatchIds) => tools.cancel(parent, dispatchIds),
    followUps,
  });
  return {
    executeTool: (request, { signal }) => hostStream('tool.stream', tools.execute(request, signal)),
    relayModelCall: (request, { signal }) =>
      hostStream('model.relay', relayModelCall({ db, deployment }, request, signal)),
    onTurnEvent: async (event) => {
      await events.handle(event);
      return {};
    },
  };
}

/** Tells a turn about the end of an external agent it started. */
export function reportExternalChildOf(
  db: LobeChatDatabase,
  child: Parameters<typeof reportExternalChild>[1],
  deliverBackgroundResults: (topicId: string) => Promise<void>,
) {
  const deployment = requireGoAgentRuntimeDeployment();
  const { signal } = turnClient(deployment);
  const services: ChildResultServices = {
    db,
    deliverBackgroundResults: (_parent, topicId) => deliverBackgroundResults(topicId),
    deployment,
    refreshMaterials: hostDependencies(db).refreshMaterials,
    signal: (request) => signal(request),
    stores: createHostStores(deployment.AGENT_RUNTIME_DEPLOYMENT_ID),
  };
  return reportExternalChild(services, child);
}

const services = new WeakMap<LobeChatDatabase, Map<string, ServiceImpl<typeof HostService>>>();

/** Requests of one process share it: a repeated call has to find the running one. */
export function hostService(db: LobeChatDatabase, deployment: GoAgentRuntimeDeployment) {
  const known = services.get(db) ?? new Map<string, ServiceImpl<typeof HostService>>();
  services.set(db, known);
  const key = JSON.stringify(deployment);
  const service = known.get(key) ?? createHostService(db, deployment);
  known.set(key, service);
  return service;
}
