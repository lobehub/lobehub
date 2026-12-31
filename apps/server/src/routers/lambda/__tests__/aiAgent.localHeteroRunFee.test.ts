// @vitest-environment node
import type { LobeChatDatabase } from '@lobechat/database';
import { agents, topics, workspaceMembers, workspaces } from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { ChatErrorType } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { aiAgentRouter } from '../aiAgent';
import { cleanupTestUser, createTestTopic, createTestUser } from './integration/setup';

let testDB: LobeChatDatabase;

const { access, holdAgentRunFee, meter, settleAgentRunFee, slots } = vi.hoisted(() => ({
  access: { permission: vi.fn(), useAgent: vi.fn() },
  holdAgentRunFee: vi.fn(),
  meter: {
    finishAgentRunMeter: vi.fn(),
    signalAgentRunMeter: vi.fn(),
    startAgentRunMeter: vi.fn(),
  },
  settleAgentRunFee: vi.fn(),
  slots: {
    acquireAgentRunSlot: vi.fn(),
    rebindAgentRunSlot: vi.fn(),
    releaseAgentRunSlot: vi.fn(),
    renewAgentRunSlot: vi.fn(),
  },
}));

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return testDB;
  }),
}));

vi.mock('@/business/server/agent-run/runFee', () => ({ holdAgentRunFee, settleAgentRunFee }));
vi.mock('@/business/server/agent-run/runMeter', () => meter);
vi.mock('@/server/services/agentRuntime/runSlots', () => slots);
vi.mock('@/business/server/trpc-middlewares/rbacPermission', async (importOriginal) => {
  const { trpc } = await import('@/libs/trpc/lambda/init');
  return {
    ...(await importOriginal<object>()),
    withScopedPermission: (action: string) =>
      trpc.middleware(({ next }) => {
        access.permission(action);
        return next();
      }),
  };
});
vi.mock('@/server/routers/lambda/_helpers/workspaceAgentGuard', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  assertCanUseWorkspaceAgent: access.useAgent,
}));

describe('local heterogeneous run fee', () => {
  let topicId: string;
  let userId: string;

  const caller = (workspaceId?: string) =>
    aiAgentRouter.createCaller({ jwtPayload: { userId }, userId, workspaceId } as any);

  beforeEach(async () => {
    testDB = await getTestDB();
    userId = await createTestUser(testDB);
    topicId = await createTestTopic(testDB, userId);
    holdAgentRunFee.mockResolvedValue(undefined);
    settleAgentRunFee.mockResolvedValue(undefined);
    slots.acquireAgentRunSlot.mockResolvedValue({ acquired: true });
    slots.renewAgentRunSlot.mockResolvedValue(true);
    for (const fn of Object.values(meter)) fn.mockResolvedValue(undefined);
  });

  afterEach(async () => {
    await cleanupTestUser(testDB, userId);
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('holds the fee of a personal run under a minted fee id', async () => {
    const { feeId } = await caller().beginLocalHeteroRunFee({ topicId });

    expect(feeId).toMatch(/^local_hetero_\d+_/);
    expect(holdAgentRunFee).toHaveBeenCalledWith({ holderId: feeId, userId });
  });

  it('refuses the run when the deployment refuses an unfunded fee', async () => {
    holdAgentRunFee.mockRejectedValue(
      new TRPCError({
        code: 'PAYMENT_REQUIRED',
        message: ChatErrorType.InsufficientBudgetForAgentRunFee,
      }),
    );

    await expect(caller().beginLocalHeteroRunFee({ topicId })).rejects.toMatchObject({
      message: ChatErrorType.InsufficientBudgetForAgentRunFee,
    });
    expect(meter.startAgentRunMeter).not.toHaveBeenCalled();
  });

  it('holds no fee for a Workspace run but measures its time', async () => {
    const { feeId } = await caller('ws_1').beginLocalHeteroRunFee({});

    expect(holdAgentRunFee).not.toHaveBeenCalled();
    expect(meter.startAgentRunMeter).toHaveBeenCalledWith(
      expect.objectContaining({
        operationId: feeId,
        runtime: 'local',
        state: 'working',
        userId,
        workspaceId: 'ws_1',
      }),
    );
  });

  it.each(['beginLocalHeteroRunFee', 'measureLocalHeteroRun'] as const)(
    '%s measures nothing for a member who may not run the agent there',
    async (procedure) => {
      const forbidden = new TRPCError({ code: 'FORBIDDEN' });

      access.permission.mockImplementationOnce(() => {
        throw forbidden;
      });
      await expect(caller('ws_1')[procedure]({})).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(access.permission).toHaveBeenCalledWith('message:create');

      access.useAgent.mockRejectedValueOnce(forbidden);
      await expect(caller('ws_1')[procedure]({ agentId: 'agt_1' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      expect(access.useAgent).toHaveBeenLastCalledWith(
        expect.objectContaining({ agentId: 'agt_1', userId, workspaceId: 'ws_1' }),
      );
      expect(meter.startAgentRunMeter).not.toHaveBeenCalled();
    },
  );

  it('refuses a Workspace run past the cap, and measures nothing', async () => {
    slots.acquireAgentRunSlot.mockResolvedValue({ acquired: false });

    await expect(caller('ws_1').beginLocalHeteroRunFee({})).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
      message: ChatErrorType.AgentConcurrencyLimitExceeded,
    });
    expect(meter.startAgentRunMeter).not.toHaveBeenCalled();
  });

  it('follows a Workspace run in its slot from start to end', async () => {
    const owner = { userId, workspaceId: 'ws_1' };
    const { feeId } = await caller('ws_1').beginLocalHeteroRunFee({});
    expect(slots.acquireAgentRunSlot).toHaveBeenCalledWith({
      enforce: true,
      holderId: feeId,
      owner,
    });

    await caller('ws_1').heartbeatLocalHeteroRun({ feeId: feeId!, waiting: true });
    expect(slots.renewAgentRunSlot).toHaveBeenLastCalledWith(owner, feeId, { parked: true });
    await caller('ws_1').heartbeatLocalHeteroRun({ feeId: feeId! });
    expect(slots.renewAgentRunSlot).toHaveBeenLastCalledWith(owner, feeId, { parked: false });

    await caller('ws_1').finishLocalHeteroRunFee({ feeId: feeId!, reason: 'done' });
    expect(slots.releaseAgentRunSlot).toHaveBeenCalledWith(owner, feeId);
  });

  it('counts a continuation in a Workspace without refusing it', async () => {
    await caller('ws_1').measureLocalHeteroRun({});
    expect(slots.acquireAgentRunSlot).toHaveBeenCalledWith(
      expect.objectContaining({ enforce: false }),
    );
  });

  it('takes no slot for a personal run', async () => {
    const { feeId } = await caller().beginLocalHeteroRunFee({ topicId });
    await caller().finishLocalHeteroRunFee({ feeId: feeId!, reason: 'done' });

    expect(slots.acquireAgentRunSlot).not.toHaveBeenCalled();
    expect(slots.releaseAgentRunSlot).not.toHaveBeenCalled();
  });

  it('measures nothing for a Workspace topic when the request names no Workspace', async () => {
    const [workspace] = await testDB
      .insert(workspaces)
      .values({ name: 'Meter', primaryOwnerId: userId, slug: `meter-${userId.slice(-8)}` } as any)
      .returning({ id: workspaces.id });
    await testDB
      .insert(workspaceMembers)
      .values({ role: 'viewer', userId, workspaceId: workspace.id });
    await testDB.update(topics).set({ workspaceId: workspace.id }).where(eq(topics.id, topicId));

    await caller().beginLocalHeteroRunFee({ topicId });

    expect(holdAgentRunFee).not.toHaveBeenCalled();
    expect(meter.startAgentRunMeter).not.toHaveBeenCalled();
  });

  it('records the agent of a personal run only when it is the caller’s own', async () => {
    const otherUserId = await createTestUser(testDB);
    const [own, foreign] = await testDB
      .insert(agents)
      .values([{ userId }, { userId: otherUserId }])
      .returning({ id: agents.id });

    try {
      await caller().beginLocalHeteroRunFee({ agentId: own.id });
      await caller().beginLocalHeteroRunFee({ agentId: foreign.id });

      await vi.waitFor(() => expect(meter.startAgentRunMeter).toHaveBeenCalledTimes(2));
      const recorded = meter.startAgentRunMeter.mock.calls.map(([params]) => params.agentId);
      expect(recorded).toEqual(expect.arrayContaining([own.id, undefined]));
    } finally {
      await cleanupTestUser(testDB, otherUserId);
    }
  });

  it('reports the run as working or waiting on each heartbeat', async () => {
    const { feeId } = await caller().beginLocalHeteroRunFee({ agentType: 'claude-code', topicId });
    await caller().heartbeatLocalHeteroRun({ feeId, waiting: true });
    await caller().heartbeatLocalHeteroRun({ feeId });

    expect(meter.startAgentRunMeter).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'claude-code', topicId }),
    );
    expect(meter.signalAgentRunMeter.mock.calls.map(([args]) => args)).toEqual([
      { operationId: feeId, state: 'waiting', userId },
      { operationId: feeId, state: 'working', userId },
    ]);
  });

  it('measures a continuation under its own id without holding a fee', async () => {
    const { feeId } = await caller().measureLocalHeteroRun({ agentType: 'codex', topicId });
    await caller().finishLocalHeteroRunFee({ feeId, reason: 'done' });

    expect(holdAgentRunFee).not.toHaveBeenCalled();
    expect(meter.startAgentRunMeter).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: feeId, provider: 'codex', state: 'working', topicId }),
    );
    expect(meter.finishAgentRunMeter).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: feeId, reason: 'done' }),
    );
  });

  it('holds and settles the fee without waiting for a meter that hangs', async () => {
    for (const fn of Object.values(meter)) fn.mockReturnValue(new Promise(() => {}));

    const { feeId } = await caller().beginLocalHeteroRunFee({ topicId });
    await caller().finishLocalHeteroRunFee({ feeId, reason: 'done' });

    expect(holdAgentRunFee).toHaveBeenCalledWith({ holderId: feeId, userId });
    expect(settleAgentRunFee).toHaveBeenCalledWith(expect.objectContaining({ operationId: feeId }));
  });

  it('runs and settles as usual when measuring fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const fn of Object.values(meter)) fn.mockRejectedValue(new Error('db down'));

    const { feeId } = await caller().beginLocalHeteroRunFee({ topicId });
    await caller().heartbeatLocalHeteroRun({ feeId });
    await caller().finishLocalHeteroRunFee({ feeId, reason: 'done' });

    expect(settleAgentRunFee).toHaveBeenCalledWith(expect.objectContaining({ operationId: feeId }));
  });

  it("rejects another user's topic without holding", async () => {
    const otherUserId = await createTestUser(testDB);
    const otherTopicId = await createTestTopic(testDB, otherUserId);

    try {
      await expect(
        caller().beginLocalHeteroRunFee({ topicId: otherTopicId }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(holdAgentRunFee).not.toHaveBeenCalled();
    } finally {
      await cleanupTestUser(testDB, otherUserId);
    }
  });

  it('settles with the duration measured from the fee id, not the client', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-10T00:00:00Z'));
    const { feeId } = await caller().beginLocalHeteroRunFee({ topicId });
    vi.setSystemTime(new Date('2026-11-10T00:00:45Z'));

    await caller().finishLocalHeteroRunFee({ feeId, reason: 'interrupted' });

    expect(settleAgentRunFee).toHaveBeenCalledWith({
      durationMs: 45_000,
      operationId: feeId,
      reason: 'interrupted',
      userId,
    });
  });

  it('takes a shorter duration Desktop reports, never a longer one', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-10T00:00:00Z'));
    const { feeId } = await caller().beginLocalHeteroRunFee({ topicId });
    vi.setSystemTime(new Date('2026-11-10T00:00:35Z'));

    await caller().finishLocalHeteroRunFee({
      durationMs: 28_000,
      feeId,
      reason: 'interrupted',
    });
    await caller().finishLocalHeteroRunFee({
      durationMs: 90_000,
      feeId,
      reason: 'interrupted',
    });

    expect(settleAgentRunFee.mock.calls.map(([args]) => args.durationMs)).toEqual([28_000, 35_000]);
    expect(meter.finishAgentRunMeter.mock.calls[0][0].endedAt).toEqual(
      new Date('2026-11-10T00:00:28Z'),
    );
  });

  it('will not settle a fee id it did not mint', async () => {
    await expect(
      caller().finishLocalHeteroRunFee({ feeId: 'op_server_run', reason: 'error' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(settleAgentRunFee).not.toHaveBeenCalled();
  });

  it('mints a fresh fee id and rebinds the slot when a queued workspace run is admitted', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const queuedAt = new Date('2026-11-10T00:00:00Z');
    vi.setSystemTime(queuedAt);
    slots.acquireAgentRunSlot.mockResolvedValueOnce({ acquired: false, queueable: true });

    const queued = await caller('ws_1').beginLocalHeteroRunFee({
      allowQueue: true,
      waitingSince: queuedAt.getTime(),
    });
    expect(queued.queued).toBe(true);

    const admittedAt = new Date('2026-11-10T00:10:00Z');
    vi.setSystemTime(admittedAt);
    slots.acquireAgentRunSlot.mockResolvedValueOnce({ acquired: true });

    const admitted = await caller('ws_1').beginLocalHeteroRunFee({
      allowQueue: true,
      holderId: queued.feeId,
      waitingSince: queuedAt.getTime(),
    });
    expect(admitted.queued).toBe(false);
    expect(admitted.feeId).not.toBe(queued.feeId);
    expect(slots.rebindAgentRunSlot).toHaveBeenCalledWith(
      { userId, workspaceId: 'ws_1' },
      queued.feeId,
      admitted.feeId,
    );

    vi.setSystemTime(new Date('2026-11-10T00:11:00Z'));
    await caller('ws_1').finishLocalHeteroRunFee({
      durationMs: 60_000,
      feeId: admitted.feeId,
      reason: 'done',
    });
    expect(meter.finishAgentRunMeter).toHaveBeenCalledWith(
      expect.objectContaining({
        endedAt: new Date('2026-11-10T00:11:00Z'),
        operationId: admitted.feeId,
      }),
    );
  });
});
