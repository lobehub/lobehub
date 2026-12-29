import { beforeEach, describe, expect, it, vi } from 'vitest';

import { topicSummaryLease } from './topicSummaryLease';

const { client, getRedisServiceClient } = vi.hoisted(() => ({
  client: { eval: vi.fn(), set: vi.fn() },
  getRedisServiceClient: vi.fn(),
}));
vi.mock('./client', () => ({ getRedisServiceClient }));

describe('topicSummaryLease', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    getRedisServiceClient.mockResolvedValue(client);
    client.set.mockResolvedValue('OK');
    client.eval.mockResolvedValue(1);
  });

  it('releases with the token it took the lease with', async () => {
    const lease = await topicSummaryLease.acquire('tpc_1');
    const [key, token, options] = client.set.mock.calls[0];
    expect(key).toBe('topic_summary_lease:v1:tpc_1');
    expect(options).toEqual({ nx: true, px: 10 * 60 * 1000 });

    await lease!.release();
    expect(client.eval).toHaveBeenCalledWith(expect.any(String), 1, key, token);
  });

  it('turns the caller away while another run holds the topic', async () => {
    client.set.mockResolvedValue(null);
    await expect(topicSummaryLease.acquire('tpc_1')).resolves.toBeUndefined();
  });

  it('lets the caller go on when Redis is missing or fails', async () => {
    client.set.mockRejectedValue(new Error('down'));
    await expect(topicSummaryLease.acquire('tpc_1')).resolves.toBeDefined();

    getRedisServiceClient.mockResolvedValue(null);
    const lease = await topicSummaryLease.acquire('tpc_1');
    await expect(lease!.release()).resolves.toBeUndefined();
  });

  it('does not fail the summary when the release fails', async () => {
    client.eval.mockRejectedValue(new Error('down'));
    const lease = await topicSummaryLease.acquire('tpc_1');
    await expect(lease!.release()).resolves.toBeUndefined();
  });
});
