// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { agentOperations, users } from '@/database/schemas';
import { useGoDeployment } from '@/server/modules/GoAgentRuntime/deployment.testHelper';

import { getTestDB } from '../../../../../packages/database/src/core/getTestDB';
import { acquireAgentRunSlot } from './runSlots';

const held = vi.hoisted(() => new Set<string>());
const holders = vi.hoisted(() => vi.fn(async () => [...held]));
vi.mock('@/business/server/agent-run/runConcurrency', async (original) => ({
  ...(await original<object>()),
  acquireAgentRunSlot: async ({ holderId }: { holderId: string }) => {
    if (held.size > 0) return { acquired: false };
    held.add(holderId);
    return { acquired: true };
  },
  releaseAgentRunSlot: async (_: string, holderId: string) => void held.delete(holderId),
}));
vi.mock('@/server/services/redis', () => ({ redisService: { agentRunSlots: { holders } } }));

const db = await getTestDB();
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: async () => db }));

const userId = 'run-slots-turns';
const send = () => acquireAgentRunSlot({ enforce: true, holderId: 'next', owner: { userId } });
const clean = async () => {
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
};
const holding = async (id: string, status?: (typeof agentOperations.$inferInsert)['status']) => {
  held.add(id);
  if (status) await db.insert(agentOperations).values({ id, status, userId });
};

useGoDeployment();
beforeEach(async () => {
  held.clear();
  vi.clearAllMocks();
  await clean();
  await db.insert(users).values({ id: userId });
});
afterAll(clean);

describe('a send while every slot is taken', () => {
  it.each(['done', 'error', 'interrupted', 'waiting_for_human'] as const)(
    'starts when the Go turn that holds the slot is %s, before its end was handled',
    async (status) => {
      await holding('op_1798459200000_agt_a_tpc_1_go_0123456789abcdef', status);
      expect(await send()).toEqual({ acquired: true });
      expect([...held]).toEqual(['next']);
    },
  );

  it.each([
    ['a turn at work', 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef', 'running'],
    [
      'a turn that waits for a sub-agent',
      'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef',
      'waiting_for_async_tool',
    ],
    [
      'a turn whose row is not stored yet',
      'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef',
      undefined,
    ],
    ['a run of the previous engine, which frees its own slot', 'op_1', 'done'],
  ] as const)('is refused by %s', async (_, id, status) => {
    await holding(id, status);
    expect(await send()).toEqual({ acquired: false });
    expect([...held]).toEqual([id]);
  });

  it('is refused when the check fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await holding('op_1798459200000_agt_a_tpc_1_go_0123456789abcdef', 'done');
    holders.mockRejectedValueOnce(new Error('redis'));
    expect(await send()).toEqual({ acquired: false });
  });
});

it('asks nobody while a slot is free', async () => {
  expect(await send()).toEqual({ acquired: true });
  expect(holders).not.toHaveBeenCalled();
});

it('asks nobody where the Go engine is not deployed', async () => {
  vi.unstubAllEnvs();
  await holding('op_1798459200000_agt_a_tpc_1_go_0123456789abcdef', 'done');
  expect(await send()).toEqual({ acquired: false });
  expect(holders).not.toHaveBeenCalled();
});
