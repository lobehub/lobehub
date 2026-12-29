// @vitest-environment node
import { agentOperations, users } from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { StaleOperationReaper } from '../StaleOperationReaper';

const finalizeAbandoned = vi.hoisted(() => vi.fn().mockResolvedValue({}));
vi.mock('../AbandonOperationService', () => ({
  // A class, so `new` works under every Vitest version (an arrow mock is not constructible).
  AbandonOperationService: class {
    finalizeAbandoned = finalizeAbandoned;
  },
}));

const db = await getTestDB();
const userId = 'stale-reaper-user';
const RUN = 'op_resumable';

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

const seedRun = (id: string, leaseAt: Date, provider = 'openai') => ({
  createdAt: leaseAt,
  id,
  provider,
  startedAt: leaseAt,
  status: 'running' as const,
  updatedAt: leaseAt,
  userId,
});

const freezeLease = (leaseAt: Date) =>
  db.update(agentOperations).set({ updatedAt: leaseAt }).where(eq(agentOperations.id, RUN));

const redriveMark = async () => {
  const [row] = await db.select().from(agentOperations).where(eq(agentOperations.id, RUN));
  return (row.metadata as { staleRedrive?: Record<string, any> } | null)?.staleRedrive;
};

/** Only `RUN` still has runtime state; every other row is dead for good. */
const buildReaper = (stepCount = () => 7) => {
  const scheduleMessage = vi.fn().mockResolvedValue('msg_1');
  const loadAgentState = vi.fn(async (id: string) =>
    id === RUN ? { host: {}, metadata: {}, status: 'running', stepCount: stepCount() } : null,
  );
  const reaper = new StaleOperationReaper(db, {
    coordinator: {
      getExecutionHistory: async () => [
        { context: { phase: 'tools_batch_result' }, stepIndex: stepCount() - 1 },
      ],
      isInterrupted: async () => false,
      loadAgentState,
    } as any,
    queueService: { scheduleMessage } as any,
  });
  return { loadAgentState, reaper, scheduleMessage };
};

beforeEach(async () => {
  finalizeAbandoned.mockClear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
  await db.insert(users).values({ id: userId });
});

describe('StaleOperationReaper - scan window', () => {
  it('reaches a run that just died behind a full page of runs past recovery', async () => {
    // Runtime state lives for two hours, so none of these can be resumed. The
    // sweep leaves them alone, and they stay `running` until they age out.
    await db
      .insert(agentOperations)
      .values([
        ...Array.from({ length: 5 }, (_, i) => seedRun(`op_dead_${i}`, minutesAgo(20 * 60 - i))),
        seedRun(RUN, minutesAgo(6)),
      ]);
    const { reaper, scheduleMessage } = buildReaper();

    const result = await reaper.sweep({ limit: 5 });

    expect(result.redriven).toBe(1);
    expect(scheduleMessage).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: RUN, stepIndex: 7 }),
    );
  });

  it('is not held up by heterogeneous runs that are only quiet', async () => {
    await db
      .insert(agentOperations)
      .values([
        ...Array.from({ length: 5 }, (_, i) =>
          seedRun(`op_cli_${i}`, minutesAgo(50 - i), 'claude-code'),
        ),
        seedRun(RUN, minutesAgo(6)),
      ]);
    const { reaper } = buildReaper();

    expect((await reaper.sweep({ limit: 5 })).redriven).toBe(1);
  });

  it('still retires a heterogeneous run silent since long before the state window', async () => {
    await db
      .insert(agentOperations)
      .values([seedRun('op_cli_dead', minutesAgo(20 * 60), 'claude-code')]);
    const { reaper } = buildReaper();

    expect((await reaper.sweep()).abandoned).toBe(1);
    expect(finalizeAbandoned).toHaveBeenCalledWith(
      'op_cli_dead',
      'stale_lease_hetero_silent',
      expect.anything(),
    );
  });
});

describe('StaleOperationReaper - redrive budget', () => {
  it('counts the budget per step, so a run that moved on is not abandoned for old deaths', async () => {
    await db.insert(agentOperations).values([seedRun(RUN, minutesAgo(6))]);
    let stepCount = 7;
    const { reaper, scheduleMessage } = buildReaper(() => stepCount);

    // Four separate deaths, each at a later step than the one before.
    for (const step of [7, 20, 41, 63]) {
      stepCount = step;
      await freezeLease(minutesAgo(6));
      expect((await reaper.sweep()).redriven).toBe(1);
    }

    expect(scheduleMessage).toHaveBeenCalledTimes(4);
    expect(finalizeAbandoned).not.toHaveBeenCalled();
  });

  it('still abandons a step that keeps dying in the same place', async () => {
    await db.insert(agentOperations).values([seedRun(RUN, minutesAgo(6))]);
    const { reaper } = buildReaper();

    for (let i = 0; i < 3; i++) {
      await freezeLease(minutesAgo(6));
      expect((await reaper.sweep()).redriven).toBe(1);
    }
    await freezeLease(minutesAgo(6));

    expect((await reaper.sweep()).abandoned).toBe(1);
  });

  it('keeps when and where each redrive happened on the row', async () => {
    const leaseAt = minutesAgo(6);
    await db.insert(agentOperations).values([seedRun(RUN, leaseAt)]);
    const { reaper } = buildReaper();

    await reaper.sweep();

    expect(await redriveMark()).toMatchObject({
      attempts: 1,
      history: [
        { at: expect.any(String), attempt: 1, leaseAt: leaseAt.toISOString(), stepIndex: 7 },
      ],
      stepIndex: 7,
    });
  });
});
