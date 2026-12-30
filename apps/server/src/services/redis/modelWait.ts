import type { ModelWait } from '@lobechat/types';
import { modelWaitSchema } from '@lobechat/types';

import { RedisKeys } from '@/server/modules/Redis';

import { getRedisServiceClient, getRedisServiceReadClient } from './client';

/** Two missed renewals. A process that is gone leaves nothing behind for longer. */
export const MODEL_WAIT_TTL_SECONDS = 150;
export const MODEL_WAIT_RENEW_MS = 60_000;

/**
 * That a model keeps a run waiting now, for a window that joins or reloads: the gateway may have
 * dropped the event, because nothing is sent while a model is silent. Runs of the previous engine
 * only, Go keeps its own. Without Redis such a window learns of the next change.
 */
export const modelWait = {
  async clear(operationId: string): Promise<void> {
    const redis = await getRedisServiceClient('agentRun');
    await redis?.del(RedisKeys.agentRun.modelWait(operationId)).catch(() => undefined);
  },

  /** `null` when there is none, and nothing when that cannot be told. */
  async get(operationId: string): Promise<ModelWait | null | undefined> {
    const redis = await getRedisServiceReadClient('agentRun');
    if (!redis) return;
    try {
      const raw = await redis.get(RedisKeys.agentRun.modelWait(operationId));
      if (!raw) return null;
      const { data } = modelWaitSchema.safeParse(JSON.parse(String(raw)));
      return data && { ...data, elapsedMs: Math.max(data.elapsedMs, Date.now() - data.since) };
    } catch {
      return;
    }
  },

  /** Has to be repeated every {@link MODEL_WAIT_RENEW_MS} for as long as it is true. */
  async set(operationId: string, wait: ModelWait): Promise<void> {
    const redis = await getRedisServiceClient('agentRun');
    await redis
      ?.set(RedisKeys.agentRun.modelWait(operationId), JSON.stringify(wait), {
        ex: MODEL_WAIT_TTL_SECONDS,
      })
      .catch(() => undefined);
  },
};
