// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  notifyNextRunSlotWaiter,
  parseTopicQueueSlotHolder,
  registerRunSlotWakeHandler,
  topicQueueSlotHolder,
} from './runSlotWake';

const mocks = vi.hoisted(() => ({
  peekNextWaiter: vi.fn(),
  scheduleMessage: vi.fn(),
}));

vi.mock('@/server/services/redis', () => ({
  redisService: {
    agentRunSlots: {
      peekNextWaiter: mocks.peekNextWaiter,
    },
  },
}));

vi.mock('@/server/services/queue', () => ({
  QueueService: vi.fn(function () {
    return {
      getImpl: () => ({}),
      scheduleMessage: mocks.scheduleMessage,
    };
  }),
}));

describe('runSlotWake', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.scheduleMessage.mockResolvedValue('msg_1');
  });

  it('encodes and parses direct topic queue holder ids', () => {
    expect(topicQueueSlotHolder('tpc_123')).toBe('topic_queue:tpc_123');
    expect(parseTopicQueueSlotHolder('topic_queue:tpc_123')).toBe('tpc_123');
    expect(parseTopicQueueSlotHolder('channel:chn_1:job_1')).toBeNull();
    expect(parseTopicQueueSlotHolder('topic_queue:')).toBeNull();
  });

  it('immediately schedules a dispatcher wakeup when the earliest waiter is a queued topic', async () => {
    mocks.peekNextWaiter.mockResolvedValue('topic_queue:tpc_9');

    await notifyNextRunSlotWaiter({ userId: 'u1', workspaceId: 'ws_1' });

    expect(mocks.peekNextWaiter).toHaveBeenCalledWith({ workspaceId: 'ws_1' });
    expect(mocks.scheduleMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        operationId: 'tpc_9',
        payload: { slotReleased: true, topicId: 'tpc_9' },
      }),
    );
  });

  it('delegates non-topic waiters to registered external wake handlers', async () => {
    mocks.peekNextWaiter.mockResolvedValue('channel:chn_7:job_3');
    const handler = vi.fn();
    const unregister = registerRunSlotWakeHandler(handler);

    try {
      await notifyNextRunSlotWaiter({ userId: 'u1', workspaceId: 'ws_1' });
      expect(mocks.scheduleMessage).not.toHaveBeenCalled();
      expect(handler).toHaveBeenCalledWith('channel:chn_7:job_3', {
        userId: 'u1',
        workspaceId: 'ws_1',
      });
    } finally {
      unregister();
    }
  });

  it('does nothing when nobody is waiting', async () => {
    mocks.peekNextWaiter.mockResolvedValue(null);

    await notifyNextRunSlotWaiter({ userId: 'u1' });

    expect(mocks.peekNextWaiter).toHaveBeenCalledWith('u1');
    expect(mocks.scheduleMessage).not.toHaveBeenCalled();
  });
});
