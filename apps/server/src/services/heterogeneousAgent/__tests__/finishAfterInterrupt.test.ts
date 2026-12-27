// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { AgentOperationModel } from '@/database/models/agentOperation';
import { agentOperations, users } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { CompletionLifecycle } from '@/server/services/agentRuntime/CompletionLifecycle';

import { HeterogeneousAgentService } from '..';
import { settleHeteroTrace } from '../finalizeTrace';
import { HeteroTraceRecorder } from '../HeteroTraceRecorder';

const USER = 'finish-after-interrupt-user';
const OPERATION_ID = 'op_1_agt_a1_tpc_t1_late';

const PARTIAL = {
  heteroSessionUsage: { totalCost: 0.02, totalTokens: 300 },
  model: 'claude-opus-4-8',
  provider: 'claude-code',
  startedAt: 1000,
  steps: [
    {
      completedAt: 19_000,
      stepIndex: 0,
      stepType: 'call_llm',
      startedAt: 1000,
      totalTokens: 300,
    },
  ],
};

let db: LobeChatDatabase;

const memoryStore = () => {
  const partials = new Map<string, unknown>([[OPERATION_ID, structuredClone(PARTIAL)]]);
  return {
    loadPartial: vi.fn(async (id: string) => structuredClone(partials.get(id) ?? null)),
    removePartial: vi.fn(async (id: string) => {
      partials.delete(id);
    }),
    save: vi.fn(async () => undefined),
    savePartial: vi.fn(async (id: string, partial: unknown) => {
      partials.set(id, partial);
    }),
  };
};

const rowOf = async () =>
  db.query.agentOperations.findFirst({ where: eq(agentOperations.id, OPERATION_ID) });

const interrupt = async (store: ReturnType<typeof memoryStore>) => {
  await new AgentOperationModel(db, USER).settleRunning(OPERATION_ID, 'interrupted');
  await settleHeteroTrace({
    db,
    keepSources: true,
    operationId: OPERATION_ID,
    params: { completionReason: 'interrupted', topicId: 't1' },
    recorder: new HeteroTraceRecorder(store as any, null),
    userId: USER,
  });
};

const finishSuccess = (
  store: ReturnType<typeof memoryStore>,
  prepare?: (service: HeterogeneousAgentService) => void,
) => {
  const service = new HeterogeneousAgentService(db, USER, {
    snapshotStore: store as any,
    streamEventManager: { publishStreamEvent: vi.fn(async () => 'ok') } as any,
    traceLog: null,
  });
  prepare?.(service);
  return service.heteroFinish({
    agentType: 'claude-code',
    operationId: OPERATION_ID,
    result: 'success',
    topicId: 't1',
  });
};

beforeEach(async () => {
  db = await getTestDB();
  await db.delete(agentOperations);
  await db.delete(users).where(eq(users.id, USER));
  await db.insert(users).values({ id: USER });
  await db.insert(agentOperations).values({
    id: OPERATION_ID,
    status: 'running',
    trigger: 'api',
    userId: USER,
  } as any);
  vi.spyOn(CompletionLifecycle.prototype, 'dispatchHooks').mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a late successful finish after a stop', () => {
  it('keeps the run interrupted, writes its totals and marks it cancelled after finish', async () => {
    const store = memoryStore();

    await interrupt(store);
    expect(store.removePartial).not.toHaveBeenCalled();
    await finishSuccess(store);

    const row = await rowOf();
    expect(row?.status).toBe('interrupted');
    expect(row?.totalTokens).toBe(300);
    expect(row?.metadata).toMatchObject({ cancelledAfterFinish: true });
  });

  it('marks it cancelled after finish when a newer run already owns the topic', async () => {
    const store = memoryStore();
    await interrupt(store);
    await finishSuccess(store, (service) => {
      vi.spyOn((service as any).topicModel, 'settleRunningOperation').mockResolvedValue({
        activeOperationId: 'op_2_agt_a1_tpc_t1_next',
        status: 'conflict',
      });
    });

    const row = await rowOf();
    expect(row?.status).toBe('interrupted');
    expect(row?.totalTokens).toBe(300);
    expect(row?.metadata).toMatchObject({ cancelledAfterFinish: true });
  });

  it('marks it cancelled after finish even when the trace cannot be rebuilt', async () => {
    const store = memoryStore();

    await interrupt(store);
    await store.removePartial(OPERATION_ID);
    await finishSuccess(store);

    const row = await rowOf();
    expect(row?.status).toBe('interrupted');
    expect(row?.metadata).toMatchObject({ cancelledAfterFinish: true });
  });
});
