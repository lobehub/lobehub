import { create, type MessageInitShape } from '@bufbuild/protobuf';

import type { LobeChatDatabase } from '@/database/type';
import {
  type LoopDeployment,
  requireLoopDeployment,
} from '@/server/modules/AgentLoop/configuration';
import type { TurnEvent } from '@/server/modules/AgentLoop/proto/host_pb';
import {
  SignalRequestSchema,
  type SignalResponse,
} from '@/server/modules/AgentLoop/proto/signal_pb';
import {
  type EstimateContextRequest,
  type EstimateContextResponse,
  GetViewRequestSchema,
  type GetViewResponse,
} from '@/server/modules/AgentLoop/proto/turn_pb';
import { createHostStore, type HostStore } from '@/server/services/redis/loopHost';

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
  store: HostStore;
  view: (init: MessageInitShape<typeof GetViewRequestSchema>) => Promise<GetViewResponse>;
}

export function turnServices(
  db: LobeChatDatabase,
  deployment: LoopDeployment = requireLoopDeployment(),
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
    store: createHostStore(deployment.LOOP_DEPLOYMENT_ID),
    view: (init) => client.getView(create(GetViewRequestSchema, init)),
  };
}
