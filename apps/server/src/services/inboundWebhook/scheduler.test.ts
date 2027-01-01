// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { scheduleInboundWebhookGroupWake, scheduleInboundWebhookWake } from './scheduler';

const boundary = vi.hoisted(() => ({
  claim: vi.fn(),
  enter: vi.fn(),
  leave: vi.fn(),
  trigger: vi.fn(),
}));
vi.mock('@/server/services/redis', () => ({
  redisService: {
    inboundWebhook: {
      claimWakeWindow: boundary.claim,
      enterWakeWindow: boundary.enter,
      leaveWakeWindow: boundary.leave,
    },
  },
}));
vi.mock('@/server/workflows/inboundWebhook', () => ({
  InboundWebhookWorkflow: { triggerWake: boundary.trigger },
}));

beforeEach(() => {
  vi.resetAllMocks();
  boundary.trigger.mockResolvedValue(undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('inbound webhook wake scheduling', () => {
  it('debounces repeated deliveries into one delayed wake', async () => {
    boundary.claim.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await scheduleInboundWebhookWake('webhook');
    await scheduleInboundWebhookWake('webhook');
    expect(boundary.trigger).toHaveBeenCalledExactlyOnceWith({ id: 'webhook' }, 10);
  });

  it('surfaces enqueue failure for the caller while pending signals remain recoverable', async () => {
    const error = new Error('queue unavailable');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    boundary.claim.mockResolvedValue(true);
    boundary.trigger.mockRejectedValue(error);
    await expect(scheduleInboundWebhookWake('webhook', 30)).rejects.toThrow(error);
  });
});

describe('waking one group for a delivery', () => {
  it('wakes at once, then once at the end of the window', async () => {
    boundary.enter
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(6200)
      .mockResolvedValueOnce(undefined);
    for (let i = 0; i < 3; i++) await scheduleInboundWebhookGroupWake('webhook', 'group');
    expect(boundary.trigger.mock.calls).toEqual([
      [{ group: 'group', id: 'webhook' }, 0, { keep: true }],
      [{ group: 'group', id: 'webhook' }, 7, { keep: true }],
    ]);
  });

  it('gives the window back when the wake could not be queued', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    boundary.enter.mockResolvedValue(0);
    boundary.trigger.mockRejectedValue(new Error('queue unavailable'));
    await expect(scheduleInboundWebhookGroupWake('webhook', 'group')).rejects.toThrow();
    expect(boundary.leave).toHaveBeenCalledWith('webhook', 'group');
  });
});
