import { create, type MessageInitShape } from '@bufbuild/protobuf';
import type { TurnEvent } from '@lobechat/proto/agent-runtime/host';
import { SignalRequestSchema, type SignalResponse } from '@lobechat/proto/agent-runtime/signal';
import {
  type EstimateContextRequest,
  type EstimateContextResponse,
  GetViewRequestSchema,
  type GetViewResponse,
} from '@lobechat/proto/agent-runtime/turn';

import type { LobeChatDatabase } from '@/database/type';
import {
  type GoAgentRuntimeDeployment,
  requireGoAgentRuntimeDeployment,
} from '@/server/modules/GoAgentRuntime/configuration';
import { createHostStores, type HostStores } from '@/server/services/redis/agentRuntimeHost';

import type { HostOperation } from '../host/operation';
import type { Renewal, RenewalParams } from '../start/renew';
import { insist, turnClient } from './client';

export interface SignalInit {
  actorId: string;
  kind: MessageInitShape<typeof SignalRequestSchema>['kind'];
  signalId: string;
  turnId: string;
}

/** What the entry points of a user need to reach a turn. */
export interface TurnServices {
  db: LobeChatDatabase;
  estimate: (request: EstimateContextRequest) => Promise<EstimateContextResponse>;
  purge: (turnId: string) => Promise<void>;
  /** Works out what a turn goes on with after a decision. */
  renew: (operation: HostOperation, request: RenewalParams) => Promise<Renewal>;
  /** Does what follows an event of a turn, as when Go sends it. */
  report: (event: TurnEvent) => Promise<unknown>;
  /** The same `signalId` always gets the first result. Undefined without a record of the turn. */
  signal: (init: SignalInit) => Promise<SignalResponse | undefined>;
  /** Each turn has its keys in one of them. */
  stores: HostStores;
  view: (init: MessageInitShape<typeof GetViewRequestSchema>) => Promise<GetViewResponse>;
}

export function turnServices(
  db: LobeChatDatabase,
  deployment: GoAgentRuntimeDeployment = requireGoAgentRuntimeDeployment(),
): TurnServices {
  const client = turnClient(deployment);
  return {
    db,
    estimate: (request) => client.estimateContext(request),
    purge: async (turnId) => {
      await insist(() => client.purge({ turnId }));
    },
    renew: async (operation, request) => {
      const { renew } = await import('../start/renew');
      return renew(db, deployment, operation, request);
    },
    report: async (event) => {
      // Loaded late: finishing a turn reaches most of the server, and this file with it.
      const { hostService } = await import('../host/service');
      await hostService(db, deployment).onTurnEvent(event, undefined as never);
    },
    signal: (init) => {
      const request = create(SignalRequestSchema, { ...init, sentAtMs: BigInt(Date.now()) });
      return insist(() => client.signal(request));
    },
    stores: createHostStores(deployment.AGENT_RUNTIME_DEPLOYMENT_ID),
    view: (init) => client.getView(create(GetViewRequestSchema, init)),
  };
}
