import { beforeEach, describe, expect, it, vi } from 'vitest';

import { cancelHeteroDelivery } from './heteroCancelSteer';

const mocks = vi.hoisted(() => ({
  deliveries: {} as Record<string, Record<string, unknown>>,
  findOwnLiveRuns: vi.fn(),
  removeHeteroDelivery: vi.fn(),
  sendHeteroControl: vi.fn(),
  settle: vi.fn(),
}));

vi.mock('@/server/services/redis', () => ({
  redisService: {
    steerQueue: {
      listHeteroDeliveries: vi.fn(
        async (operationId: string) => mocks.deliveries[operationId] ?? {},
      ),
      removeHeteroDelivery: mocks.removeHeteroDelivery,
      settle: mocks.settle,
    },
  },
}));
vi.mock('./heteroControl', () => ({ sendHeteroControl: mocks.sendHeteroControl }));
vi.mock('./liveRuns', () => ({ findOwnLiveRuns: mocks.findOwnLiveRuns }));

const ctx = { db: {} as any };
const scope = { threadId: null, topicId: 'tpc-1', userId: 'user-1' };

const delivery = (entryIds: string[]) => ({
  content: 'merged',
  drainId: 'drain-1',
  entryId: entryIds[0],
  ...(entryIds.length > 1 && { entryIds }),
  scope,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.deliveries = { 'op-1': { 'msg-1': delivery(['e1']) } };
  mocks.findOwnLiveRuns.mockResolvedValue(['op-1']);
  mocks.sendHeteroControl.mockResolvedValue({
    id: 'ctl-1',
    state: { data: { cancelled: true }, status: 'ok' },
  });
});

describe('cancelHeteroDelivery', () => {
  it('asks the run to drop the message and acknowledges the withdrawn follow-up', async () => {
    await expect(cancelHeteroDelivery(ctx, scope, 'e1')).resolves.toBe(true);

    expect(mocks.sendHeteroControl).toHaveBeenCalledWith(
      'op-1',
      'cancel_steer',
      { messageId: 'msg-1' },
      expect.objectContaining({ timeoutMs: expect.any(Number) }),
    );
    expect(mocks.settle).toHaveBeenCalledTimes(1);
    expect(mocks.settle).toHaveBeenCalledWith(scope, 'drain-1');
    expect(mocks.removeHeteroDelivery).toHaveBeenCalledWith('op-1', 'msg-1');
  });

  it('puts the follow-ups merged with it back in the queue', async () => {
    mocks.deliveries = { 'op-1': { 'msg-1': delivery(['e1', 'e2', 'e3']) } };

    await expect(cancelHeteroDelivery(ctx, scope, 'e2')).resolves.toBe(true);

    expect(mocks.settle).toHaveBeenNthCalledWith(1, scope, 'drain-1', ['e1', 'e3']);
    expect(mocks.settle).toHaveBeenNthCalledWith(2, scope, 'drain-1');
  });

  it.each([
    ['the agent read it already', { data: { cancelled: false }, status: 'ok' }],
    ['the run has no handler for it', { status: 'unsupported' }],
    ['no poller claimed it', { status: 'expired' }],
    ['the handler failed', { error: 'closed', status: 'error' }],
  ])('leaves it with the agent when %s', async (_case, state) => {
    mocks.sendHeteroControl.mockResolvedValue({ id: 'ctl-1', state });

    await expect(cancelHeteroDelivery(ctx, scope, 'e1')).resolves.toBe(false);
    expect(mocks.settle).not.toHaveBeenCalled();
    expect(mocks.removeHeteroDelivery).not.toHaveBeenCalled();
  });

  it('asks nothing when no live run of the caller holds it', async () => {
    await expect(cancelHeteroDelivery(ctx, scope, 'e-other')).resolves.toBe(false);
    expect(mocks.sendHeteroControl).not.toHaveBeenCalled();
  });
});
