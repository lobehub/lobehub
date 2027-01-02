import { RedisKeys } from '@/server/modules/Redis';

import { getRedisServiceClient } from './client';

const getClient = () => getRedisServiceClient('agentRun');

const KEY_TTL_SECONDS = 24 * 60 * 60;

export interface HeteroActivityState {
  lastRealEventAt: number;
  waiting: boolean;
}

/**
 * Tracks when a heterogeneous run last emitted real (non-heartbeat) activity
 * and whether it is explicitly waiting on a human intervention or caller tool.
 *
 * Used by `heteroIngest` to cap pure-heartbeat idle streaks from older CLI /
 * Desktop versions that do not pause heartbeats on their own. Fails open when
 * Redis is unavailable so live runs are never interrupted by cache blips.
 */
export const heteroActivity = {
  async clear(operationId: string): Promise<void> {
    const redis = await getClient();
    if (!redis) return;
    await redis.del(RedisKeys.agentRun.heteroActivity(operationId)).catch(() => undefined);
  },

  async get(operationId: string): Promise<HeteroActivityState | null> {
    const redis = await getClient();
    if (!redis) return null;
    try {
      const raw = await redis.get(RedisKeys.agentRun.heteroActivity(operationId));
      if (!raw) return null;
      const parsed = JSON.parse(String(raw)) as Partial<HeteroActivityState>;
      if (typeof parsed.lastRealEventAt !== 'number' || typeof parsed.waiting !== 'boolean') {
        return null;
      }
      return { lastRealEventAt: parsed.lastRealEventAt, waiting: parsed.waiting };
    } catch {
      return null;
    }
  },

  async recordActivity(
    operationId: string,
    params: { at: number; waiting: boolean },
  ): Promise<void> {
    const redis = await getClient();
    if (!redis) return;
    await redis
      .set(
        RedisKeys.agentRun.heteroActivity(operationId),
        JSON.stringify({ lastRealEventAt: params.at, waiting: params.waiting }),
        { ex: KEY_TTL_SECONDS },
      )
      .catch(() => undefined);
  },
};
