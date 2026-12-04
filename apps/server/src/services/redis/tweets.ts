import { RedisKeys } from '@/server/modules/Redis';

import { readThroughRedis } from './cache';
import { getRedisServiceClient } from './client';

const TTL_MS = 30 * 60 * 1000;

export const tweets = {
  /**
   * A public post, shared by every user for half an hour. `null` (deleted,
   * protected) is remembered too, so a dead link in a busy Channel is not
   * looked up again by each reader; a read that throws is not.
   */
  async remember<T>(tweetId: string, read: () => Promise<T | null>): Promise<T | null> {
    const { tweet } = await readThroughRedis(
      await getRedisServiceClient('integrations'),
      RedisKeys.integrations.tweet(tweetId),
      async () => ({ tweet: await read() }),
      { ttlMs: TTL_MS },
    );
    return tweet;
  },
};
