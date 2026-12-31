// @vitest-environment node
import { afterAll, describe, expect, it, vi } from 'vitest';

/**
 * Runs the merge window script against a real Redis or Valkey. Skipped unless
 * `STEER_QUEUE_REAL_REDIS_URL` points at a disposable instance.
 */
const url = vi.hoisted(() => {
  vi.stubEnv('AGENT_RUNTIME_REDIS_URL', process.env.STEER_QUEUE_REAL_REDIS_URL);
  return process.env.STEER_QUEUE_REAL_REDIS_URL;
});

describe.skipIf(!url)('merge windows of a webhook (real Redis)', () => {
  afterAll(() => vi.unstubAllEnvs());

  it('wakes at once, then once per window however many arrive together', async () => {
    const { inboundWebhook } = await import('./inboundWebhook');
    const { closeAgentRuntimeRedisClient } = await import('@/server/modules/Redis/agentRuntime');
    const { getAgentRuntimeRedisClient } = await import('./client');
    const id = crypto.randomUUID();
    const enter = () => inboundWebhook.enterWakeWindow(id, 'group');
    const burst = await Promise.all(Array.from({ length: 8 }, enter));
    expect(burst.filter((delay) => delay === 0)).toHaveLength(1);
    expect(burst.filter((delay) => delay && delay > 9000 && delay <= 10_000)).toHaveLength(1);
    expect(burst.filter((delay) => delay === undefined)).toHaveLength(6);
    const redis = await getAgentRuntimeRedisClient();
    expect(await redis!.pttl(`inbound-webhook:wake_window:v1:${id}:group`)).toBeGreaterThan(18_000);
    await inboundWebhook.leaveWakeWindow(id, 'group');
    expect(await enter()).toBe(0);
    await inboundWebhook.leaveWakeWindow(id, 'group');
    await closeAgentRuntimeRedisClient();
  });
});
