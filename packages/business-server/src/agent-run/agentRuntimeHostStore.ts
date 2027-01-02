/**
 * Nothing asks this any more: with `AGENT_RUNTIME_REDIS_URL`, what this server keeps about a new turn
 * of the Go engine is always in the Redis there. Goes away together with the switch behind it.
 */
export const areHostKeysInAgentRuntimeRedis = async (): Promise<boolean> => false;
