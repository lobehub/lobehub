import { create, type MessageInitShape } from '@bufbuild/protobuf';

import type { LobeChatDatabase } from '@/database/type';
import {
  type LoopDeployment,
  requireLoopDeployment,
} from '@/server/modules/AgentLoop/configuration';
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
    signal: (init) => {
      const request = create(SignalRequestSchema, { ...init, sentAtMs: BigInt(Date.now()) });
      return insist(() => client.signal(request));
    },
    store: createHostStore(deployment.LOOP_DEPLOYMENT_ID),
    view: (init) => client.getView(create(GetViewRequestSchema, init)),
  };
}
