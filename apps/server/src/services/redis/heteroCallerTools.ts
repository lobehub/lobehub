import { getRedisConfig } from '@/envs/redis';
import { RedisKeys } from '@/server/modules/Redis';

import { getPatientRedisServiceClient } from './client';

// Pending calls live only here, with nothing to fall back to, so they must not sit behind
// the send-path client's circuit: one slow command there fails every read for 30 s.
const getClient = () => getPatientRedisServiceClient('agentRun');

// Matches the run's stream retention: past it nothing can deliver a result anyway.
const KEY_TTL_SECONDS = 2 * 60 * 60;

export interface HeteroPendingCallerToolCall {
  arguments: string;
  createdAt: number;
  id: string;
  name: string;
}

// Each script runs as one Redis command, so registering a call and settling it
// cannot interleave: a request the device sends again after the call was
// answered (a redelivered ingest batch) never brings it back as pending.
export const ADD_CALLER_TOOL_CALL_SCRIPT = `
if redis.call('HEXISTS', KEYS[2], ARGV[1]) == 1 then return 0 end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
redis.call('EXPIRE', KEYS[1], ARGV[3])
return 1
`;

export const TAKE_CALLER_TOOL_CALLS_SCRIPT = `
local taken = {}
for i = 2, #ARGV do
  if redis.call('HDEL', KEYS[1], ARGV[i]) == 1 then
    redis.call('HSET', KEYS[2], ARGV[i], '1')
    taken[#taken + 1] = ARGV[i]
  end
end
if #taken > 0 then redis.call('EXPIRE', KEYS[2], ARGV[1]) end
return taken
`;

export const RESTORE_CALLER_TOOL_CALLS_SCRIPT = `
for i = 2, #ARGV, 2 do
  redis.call('HDEL', KEYS[2], ARGV[i])
  redis.call('HSET', KEYS[1], ARGV[i], ARGV[i + 1])
end
redis.call('EXPIRE', KEYS[1], ARGV[1])
return 1
`;

const keysOf = (operationId: string) =>
  [
    RedisKeys.agentRun.heteroCallerTools(operationId),
    RedisKeys.agentRun.heteroCallerToolsSettled(operationId),
  ] as const;

const requireClient = async () => {
  if (!getRedisConfig().enabled) {
    throw new Error('Caller tool calls need Redis, which is not configured');
  }
  const redis = await getClient();
  if (!redis) throw new Error('Caller tool calls could not reach Redis');
  return redis;
};

export const heteroCallerTools = {
  async add(operationId: string, call: HeteroPendingCallerToolCall): Promise<void> {
    const redis = await requireClient();
    await redis.eval(
      ADD_CALLER_TOOL_CALL_SCRIPT,
      2,
      ...keysOf(operationId),
      call.id,
      JSON.stringify(call),
      KEY_TTL_SECONDS,
    );
  },

  async available(): Promise<boolean> {
    return getRedisConfig().enabled;
  },

  async clear(operationId: string): Promise<void> {
    const redis = await getClient();
    if (!redis) return;
    await redis.del(...keysOf(operationId)).catch(() => undefined);
  },

  async list(operationId: string): Promise<HeteroPendingCallerToolCall[]> {
    const redis = await requireClient();
    const raw = (await redis.hgetall(RedisKeys.agentRun.heteroCallerTools(operationId))) ?? {};
    return Object.values(raw)
      .flatMap((value) => {
        try {
          return [JSON.parse(String(value)) as HeteroPendingCallerToolCall];
        } catch {
          return [];
        }
      })
      .sort((a, b) => a.createdAt - b.createdAt);
  },

  /** Puts calls taken for results that could not be delivered back to pending. */
  async restore(operationId: string, calls: HeteroPendingCallerToolCall[]): Promise<void> {
    if (calls.length === 0) return;
    const redis = await requireClient();
    await redis.eval(
      RESTORE_CALLER_TOOL_CALLS_SCRIPT,
      2,
      ...keysOf(operationId),
      KEY_TTL_SECONDS,
      ...calls.flatMap((call) => [call.id, JSON.stringify(call)]),
    );
  },

  /** Settles the given calls and returns the ids that were still pending. */
  async take(operationId: string, ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const redis = await requireClient();
    const taken = await redis.eval<string[]>(
      TAKE_CALLER_TOOL_CALLS_SCRIPT,
      2,
      ...keysOf(operationId),
      KEY_TTL_SECONDS,
      ...ids,
    );
    return Array.isArray(taken) ? taken.map(String) : [];
  },
};
