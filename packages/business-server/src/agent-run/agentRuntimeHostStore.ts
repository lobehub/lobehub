/**
 * Whether what this server keeps about a new turn of the Go engine, such as who runs a tool, is in
 * the Redis at `AGENT_RUNTIME_REDIS_URL` instead of `REDIS_URL`. Asked once for each turn, when it
 * is accepted, so it answers from memory. Without that variable it is not asked.
 */
export const areHostKeysInAgentRuntimeRedis = async (): Promise<boolean> => false;
