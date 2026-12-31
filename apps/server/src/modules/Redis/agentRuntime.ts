import { redisEnv } from '@/envs/redis';

import { createPrivateRedisConnection } from './privateConnection';

/**
 * The process-wide connection to the Redis at `AGENT_RUNTIME_REDIS_URL`: the instance the Go
 * agent engine keeps its turns in. The engine owns its `agent:*` keys. The URL may carry an
 * account of this server's own.
 *
 * It may run in cluster mode behind one address (ElastiCache Serverless), so the keys of one
 * command, transaction or script must share a slot. Only the Redis service
 * (`@/server/services/redis`) uses it.
 */
const connection = createPrivateRedisConnection({
  getUrl: () => redisEnv.AGENT_RUNTIME_REDIS_URL || undefined,
  label: 'Agent Runtime Redis',
  logPrefix: 'AgentRuntimeRedis',
  slotName: 'lobehub.agentRuntimeRedis.client',
});

export const getAgentRuntimeRedisClient = connection.get;

export const closeAgentRuntimeRedisClient = connection.close;
