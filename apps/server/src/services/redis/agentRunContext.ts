import type { RuntimeAdditionalContextFragment } from '@lobechat/types';

import { RedisKeys } from '@/server/modules/Redis';

import { getRedisServiceClient } from './client';

const getClient = () => getRedisServiceClient('agentRun');

// A run can sit parked on the caller's tools or an approval for days; the
// replacement has to outlive that, and is dropped with the run's other state.
const CONTEXT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The latest `additionalContexts` a caller sent for a live run. Kept apart from
 * the agent state because the step loop owns that object: a write into it while
 * a step runs would be lost when the step saves. Steps read this at the start
 * of each LLM call instead, so a replacement lands on the next call.
 */
export const agentRunContext = {
  /** Drops it once nothing reads it any more. A failure leaves it to expire. */
  async discard(operationId: string): Promise<void> {
    const redis = await getClient();
    await redis?.del(RedisKeys.agentRun.runContext(operationId)).catch(() => {});
  },

  /** `undefined` when none was sent, or Redis cannot be read (the state copy then applies). */
  async get(operationId: string): Promise<RuntimeAdditionalContextFragment[] | undefined> {
    const redis = await getClient();
    if (!redis) return;

    try {
      const raw = await redis.get(RedisKeys.agentRun.runContext(operationId));
      if (typeof raw !== 'string') return;
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : undefined;
    } catch {
      return;
    }
  },

  /** @returns false when Redis is not there to hold it — the replacement did not land. */
  async set(operationId: string, fragments: RuntimeAdditionalContextFragment[]): Promise<boolean> {
    const redis = await getClient();
    if (!redis) return false;

    try {
      await redis.set(RedisKeys.agentRun.runContext(operationId), JSON.stringify(fragments), {
        px: CONTEXT_TTL_MS,
      });
      return true;
    } catch {
      return false;
    }
  },
};
