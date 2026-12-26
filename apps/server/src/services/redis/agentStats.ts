import type { AgentProfileStats } from '@lobechat/types';

import { RedisKeys } from '@/server/modules/Redis';

import { readThroughRedis } from './cache';
import { getRedisServiceClient } from './client';

/** Long enough that reopening a profile skips the aggregate, short enough to feel live. */
const PROFILE_TTL_MS = 5 * 60 * 1000;

export const agentStats = {
  /**
   * An agent's profile figures for one caller's data scope, served from Redis for five
   * minutes. Without Redis, or on a Redis failure, `read()` answers directly.
   */
  async rememberProfile(
    scope: { agentId: string; userId: string; workspaceId?: string },
    read: () => Promise<AgentProfileStats>,
  ): Promise<AgentProfileStats> {
    return readThroughRedis(
      await getRedisServiceClient('agentStats'),
      RedisKeys.agentStats.profile(scope.userId, scope.workspaceId ?? 'personal', scope.agentId),
      read,
      { ttlMs: PROFILE_TTL_MS },
    );
  },
};
