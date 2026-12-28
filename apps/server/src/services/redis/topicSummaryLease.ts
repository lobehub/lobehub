import { randomUUID } from 'node:crypto';

import { RedisKeys } from '@/server/modules/Redis';

import { getRedisServiceClient } from './client';

const getClient = () => getRedisServiceClient('aiGeneration');

// Longer than one summary step, which ends its model call well within two minutes, and shorter than
// the hour between two dispatches: a run that died with the lease only skips the current one.
const LEASE_MS = 10 * 60 * 1000;

const RELEASE_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0
`;

export interface TopicSummaryLease {
  release: () => Promise<void>;
}

const UNGUARDED: TopicSummaryLease = { release: async () => {} };

/**
 * One background summary at a time per topic.
 *
 * QStash delivers a step again when its answer does not arrive in time, while the first delivery is
 * still waiting for the model. The holder is a token of its own, not the workflow run id: both
 * deliveries carry the same run id.
 */
export const topicSummaryLease = {
  /**
   * @returns `undefined` while another run holds the topic. Without Redis, or when the command fails,
   * the caller may go on: the write fence in the database still keeps the first summary.
   */
  async acquire(topicId: string): Promise<TopicSummaryLease | undefined> {
    const redis = await getClient();
    if (!redis) return UNGUARDED;

    const key = RedisKeys.aiGeneration.topicSummaryLease(topicId);
    const token = randomUUID();
    try {
      if ((await redis.set(key, token, { nx: true, px: LEASE_MS })) !== 'OK') return;
    } catch {
      return UNGUARDED;
    }

    return {
      /** Best effort: a lease that cannot be released lapses. */
      release: async () => {
        await redis.eval(RELEASE_SCRIPT, 1, key, token).catch(() => undefined);
      },
    };
  },
};
