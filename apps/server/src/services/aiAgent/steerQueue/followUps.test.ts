import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  append: vi.fn(),
  completedNormally: vi.fn(),
  remove: vi.fn(),
  notifyFollowUp: vi.fn(),
  cancelHeteroDelivery: vi.fn(),
  entryState: vi.fn(),
  findOwnLiveRuns: vi.fn(),
  isRunAlive: vi.fn(),
}));

vi.mock('@/server/services/agentLoop/inbox', () => ({ notifyFollowUp: mocks.notifyFollowUp }));
vi.mock('@/server/services/redis', () => ({
  redisService: {
    steerQueue: { append: mocks.append, entryState: mocks.entryState, remove: mocks.remove },
  },
}));
vi.mock('./heteroCancelSteer', () => ({ cancelHeteroDelivery: mocks.cancelHeteroDelivery }));
vi.mock('./liveRuns', () => ({
  completedNormally: mocks.completedNormally,
  findOwnLiveRuns: mocks.findOwnLiveRuns,
  isRunAlive: mocks.isRunAlive,
}));
vi.mock('@/server/services/aiAgent/agentSenderResolver', () => ({ resolveAgentSender: vi.fn() }));

const { queueFollowUp, withdrawFollowUp } = await import('./followUps');

const ctx = { db: {} as any, userId: 'user-1' };
const scope = { threadId: null, topicId: 'tpc-1', userId: 'user-1' };
const request = { agentId: 'agt-1', prompt: 'more' } as any;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findOwnLiveRuns.mockResolvedValue(['op-newer', 'op-older']);
  mocks.append.mockResolvedValue(1);
  mocks.isRunAlive.mockResolvedValue(true);
});

describe('queueFollowUp behindOperationId', () => {
  it.each(['steer', 'queue'] as const)(
    'queues %s behind a Go turn before sending only the notification',
    async (followUpMode) => {
      const operationId = 'op_go_' + 'a'.repeat(32);
      mocks.findOwnLiveRuns.mockResolvedValue([operationId]);
      mocks.entryState.mockResolvedValueOnce('absent');
      const result = await queueFollowUp(ctx, { request, scope, id: 'entry', followUpMode });
      expect(result).toEqual({ id: 'entry', queued: true, state: 'queued', length: 1 });
      expect(mocks.append).toHaveBeenCalledWith(
        scope,
        expect.objectContaining({ request, followUpMode }),
        operationId,
      );
      expect(mocks.notifyFollowUp).toHaveBeenCalledWith(
        ctx.db,
        operationId,
        'entry',
        ctx.userId,
        followUpMode,
      );
      expect(mocks.append.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.notifyFollowUp.mock.invocationCallOrder[0],
      );
    },
  );
  it('keeps an accepted entry if its notification fails and replays the same id', async () => {
    mocks.findOwnLiveRuns.mockResolvedValue(['op_go_' + 'a'.repeat(32)]);
    mocks.notifyFollowUp.mockRejectedValueOnce(new Error('lost notification'));
    mocks.entryState.mockResolvedValueOnce('absent').mockResolvedValueOnce('taken');
    expect(await queueFollowUp(ctx, { request, scope, id: 'entry' })).toMatchObject({
      queued: true,
      state: 'queued',
    });
    expect(await queueFollowUp(ctx, { request, scope, id: 'entry' })).toMatchObject({
      queued: true,
      state: 'taken',
    });
    expect(mocks.append).toHaveBeenCalledTimes(1);
  });
  it.each(['op_go_' + 'b'.repeat(32), 'legacy'])(
    'retains the queue when %s stops or fails during append',
    async (operationId) => {
      mocks.findOwnLiveRuns.mockResolvedValue([operationId]);
      mocks.isRunAlive.mockResolvedValue(false);
      mocks.completedNormally.mockResolvedValue(false);
      expect(await queueFollowUp(ctx, { request, scope })).toMatchObject({ queued: true });
      expect(mocks.remove).not.toHaveBeenCalled();
    },
  );

  it('queues behind the newest live run when no run is named', async () => {
    const result = await queueFollowUp(ctx, { request, scope });
    expect(result).toMatchObject({ length: 1, queued: true, state: 'queued' });
    expect(mocks.append).toHaveBeenCalledWith(scope, expect.anything(), 'op-newer');
  });

  it('stores nothing when the named run is not the one taking messages', async () => {
    const result = await queueFollowUp(ctx, { behindOperationId: 'op-older', request, scope });
    expect(result).toEqual({ queued: false, reason: 'idle' });
    expect(mocks.append).not.toHaveBeenCalled();
  });

  it('queues behind the named run when it is the newest live one', async () => {
    await queueFollowUp(ctx, { behindOperationId: 'op-newer', request, scope });
    expect(mocks.append).toHaveBeenCalledWith(scope, expect.anything(), 'op-newer');
  });
});

describe('withdrawFollowUp', () => {
  it('withdraws a waiting follow-up without asking the run', async () => {
    mocks.entryState.mockResolvedValue('removed');

    await expect(withdrawFollowUp(ctx, scope, 'e1', { cancelDelivery: true })).resolves.toEqual({
      removed: true,
      state: 'removed',
    });
    expect(mocks.cancelHeteroDelivery).not.toHaveBeenCalled();
  });

  it('takes one being delivered back from the agent when asked to', async () => {
    mocks.entryState.mockResolvedValue('delivering');
    mocks.cancelHeteroDelivery.mockResolvedValue(true);

    await expect(withdrawFollowUp(ctx, scope, 'e1', { cancelDelivery: true })).resolves.toEqual({
      removed: true,
      state: 'removed',
    });
    expect(mocks.cancelHeteroDelivery).toHaveBeenCalledWith(ctx, scope, 'e1');
  });

  it('reports one the agent keeps as still delivering', async () => {
    mocks.entryState.mockResolvedValue('delivering');
    mocks.cancelHeteroDelivery.mockResolvedValue(false);

    await expect(withdrawFollowUp(ctx, scope, 'e1', { cancelDelivery: true })).resolves.toEqual({
      removed: false,
      state: 'delivering',
    });
  });

  it('leaves one being delivered alone unless asked to take it back', async () => {
    mocks.entryState.mockResolvedValue('delivering');

    await expect(withdrawFollowUp(ctx, scope, 'e1')).resolves.toEqual({
      removed: false,
      state: 'delivering',
    });
    expect(mocks.cancelHeteroDelivery).not.toHaveBeenCalled();
  });
});
