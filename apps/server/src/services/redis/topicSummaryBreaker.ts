import { RedisKeys } from '@/server/modules/Redis';

import { getRedisServiceClient } from './client';

/** Failed calls in a row, over all topics of the payer, that open the breaker. */
const FAILURE_THRESHOLD = 3;
const FIRST_COOLDOWN_MS = 30 * 60 * 1000;
const MAX_COOLDOWN_MS = 24 * 60 * 60 * 1000;
// Longer than one summary call. A probe that never reports back frees its place after this.
const PROBE_LEASE_MS = 10 * 60 * 1000;
// Outlives the longest cooldown, so the next failed probe still finds how often it opened before.
const STATE_TTL_SECONDS = 2 * 24 * 60 * 60;

export interface TopicSummaryBreakerTarget {
  model: string;
  provider: string;
  userId: string;
  /** A workspace configures its own providers, so the same names can be another endpoint there. */
  workspaceId?: string;
}

/** `half-open`: the cooldown is over and the next call decides whether it closes or opens again. */
export type TopicSummaryBreakerState = 'closed' | 'half-open' | 'open';

const getClient = () => getRedisServiceClient('aiGeneration');

const keysOf = (target: TopicSummaryBreakerTarget) => ({
  failures: RedisKeys.aiGeneration.topicSummaryBreaker(target, 'failures'),
  /** Exists only while the breaker is open; its TTL is the cooldown. */
  open: RedisKeys.aiGeneration.topicSummaryBreaker(target, 'open'),
  /** How many times it opened since the last answer; decides the next cooldown. */
  opens: RedisKeys.aiGeneration.topicSummaryBreaker(target, 'opens'),
  probe: RedisKeys.aiGeneration.topicSummaryBreaker(target, 'probe'),
});

/**
 * Stops the background topic summary from calling a model that keeps failing for one payer.
 *
 * Without Redis, or when a command fails, the breaker is closed: the per-topic retry limit in the
 * database still bounds the calls.
 */
export const topicSummaryBreaker = {
  /** Read only, for the dispatch: claims nothing. */
  async state(target: TopicSummaryBreakerTarget): Promise<TopicSummaryBreakerState> {
    const redis = await getClient();
    if (!redis) return 'closed';

    const keys = keysOf(target);
    try {
      const [open, opens] = await redis.mget(keys.open, keys.opens);
      if (open !== null) return 'open';
      return opens === null ? 'closed' : 'half-open';
    } catch {
      return 'closed';
    }
  },

  /**
   * Ask right before a model call. Half-open lets a single caller through.
   *
   * @returns `open` when the call must not be made
   */
  async acquire(target: TopicSummaryBreakerTarget): Promise<TopicSummaryBreakerState> {
    const state = await topicSummaryBreaker.state(target);
    if (state !== 'half-open') return state;

    const redis = await getClient();
    if (!redis) return 'closed';
    try {
      const claimed = await redis.set(keysOf(target).probe, '1', { nx: true, px: PROBE_LEASE_MS });
      return claimed === 'OK' ? 'half-open' : 'open';
    } catch {
      return 'closed';
    }
  },

  /** @returns the cooldown when this failure opened the breaker */
  async recordFailure(target: TopicSummaryBreakerTarget): Promise<number | undefined> {
    const redis = await getClient();
    if (!redis) return;

    const keys = keysOf(target);
    try {
      const [open, opens] = await redis.mget(keys.open, keys.opens);
      // Sent before it opened, so it says nothing about the time since.
      if (open !== null) return;

      if (opens === null) {
        const failures = await redis.incr(keys.failures);
        await redis.expire(keys.failures, STATE_TTL_SECONDS);
        if (failures < FAILURE_THRESHOLD) return;
      }

      const cooldownMs = Math.min(FIRST_COOLDOWN_MS * 2 ** Number(opens ?? 0), MAX_COOLDOWN_MS);
      // Two calls can fail at once: only the one that opens it lengthens the next cooldown.
      const opened = await redis.set(keys.open, '1', { nx: true, px: cooldownMs });
      if (opened !== 'OK') return;

      await redis.incr(keys.opens);
      await redis.expire(keys.opens, STATE_TTL_SECONDS);
      await redis.del(keys.probe);
      return cooldownMs;
    } catch {
      return;
    }
  },

  /** The provider answered, so the run of failures is over. */
  async reset(target: TopicSummaryBreakerTarget): Promise<void> {
    const redis = await getClient();
    await redis?.del(...Object.values(keysOf(target))).catch(() => undefined);
  },
};
