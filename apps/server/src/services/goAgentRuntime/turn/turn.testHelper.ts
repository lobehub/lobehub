import { create, fromBinary, type MessageInitShape, toBinary } from '@bufbuild/protobuf';
import {
  PlanSchema,
  SignalRequestSchema,
  SignalResponseSchema,
  SignalStatus,
} from '@lobechat/proto/agent-runtime/signal';
import {
  EstimateContextResponseSchema,
  type GetViewResponse,
  GetViewResponseSchema,
} from '@lobechat/proto/agent-runtime/turn';
import { vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';
import { type HostStores, hostStores, memoryStore } from '@/server/services/redis/agentRuntimeHost';

import type { SignalInit, TurnServices } from './services';

export const turnId = 'op_1798459200000_agt_a_tpc_b_go_0123456789abcdef0123456789abcdef';

export const answer = (
  status = SignalStatus.ACCEPTED,
  values: MessageInitShape<typeof SignalResponseSchema> = {},
) => create(SignalResponseSchema, { ...values, status });

/** A Go engine that gives every signal the same answer. */
export const fakeTurn = (
  db: LobeChatDatabase,
  status?: SignalStatus,
  stores: HostStores = hostStores(memoryStore()),
) => ({
  db,
  estimate: vi.fn<TurnServices['estimate']>(async () => create(EstimateContextResponseSchema, {})),
  purge: vi.fn(async () => {}),
  renew: vi.fn<TurnServices['renew']>(async () => ({
    keep: async () => {},
    plan: create(PlanSchema, { materialsJson: '{"input":{}}', maxSteps: 7 }),
  })),
  report: vi.fn<TurnServices['report']>(async () => {}),
  signal: vi.fn<TurnServices['signal']>(async () => answer(status)),
  stores,
  view: vi.fn(async (): Promise<GetViewResponse> => create(GetViewResponseSchema, {})),
});
export type FakeTurn = ReturnType<typeof fakeTurn>;

/** What Go receives. */
export const signals = ({ signal }: Pick<FakeTurn, 'signal'>) =>
  signal.mock.calls.map(([init]: [SignalInit]) => {
    const { actorId, kind, signalId, turnId } = fromBinary(
      SignalRequestSchema,
      toBinary(SignalRequestSchema, create(SignalRequestSchema, init)),
    );
    return { ...(kind.value as any), actorId, case: kind.case, signalId, turnId };
  });
