export type RedisPipelineReplies = [Error | null, unknown][];

/**
 * The pipeline commands needed for single-key fan-out on Redis Cluster.
 * Both `BaseRedisProvider` and raw `ioredis` clients satisfy this shape.
 */
export interface ClusterPipelineClient {
  pipeline: () => {
    del: (key: string) => unknown;
    exec: () => Promise<RedisPipelineReplies | null>;
    get: (key: string) => unknown;
  };
}

const PROXY_CROSS_SLOT_PATTERN = /keys must (?:be )?in (?:the )?same slot/i;

/**
 * Match Redis Cluster cross-slot rejections across native errors, cluster
 * proxies, and ioredis `ExecAbortError.previousErrors`.
 */
export const isCrossSlotError = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false;
  if (error.message.startsWith('CROSSSLOT') || PROXY_CROSS_SLOT_PATTERN.test(error.message)) {
    return true;
  }
  const previousErrors = (error as { previousErrors?: unknown }).previousErrors;
  return Array.isArray(previousErrors) && previousErrors.some(isCrossSlotError);
};

/** Ensure a pipeline/transaction returned replies and that none carry a Redis error. */
export const unwrapRedisReplies = (
  replies: RedisPipelineReplies | null,
  abortedMessage: string,
): RedisPipelineReplies => {
  if (!replies) throw new Error(abortedMessage);
  const failed = replies.find(([error]) => error);
  if (failed) throw failed[0];
  return replies;
};

/** Read keys with pipelined single-key GETs so Redis Cluster never sees a cross-slot MGET. */
export const pipelineGet = async (
  client: ClusterPipelineClient,
  keys: string[],
): Promise<(string | null)[]> => {
  if (!keys.length) return [];
  const pipeline = client.pipeline();
  for (const key of keys) pipeline.get(key);
  const replies = unwrapRedisReplies(await pipeline.exec(), 'Redis pipeline GET was aborted');
  return replies.map(([, value]) => (value ?? null) as string | null);
};

/** Delete keys with pipelined single-key DELs so Redis Cluster never sees a cross-slot DEL. */
export const pipelineDel = async (client: ClusterPipelineClient, keys: string[]): Promise<void> => {
  if (!keys.length) return;
  const pipeline = client.pipeline();
  for (const key of keys) pipeline.del(key);
  unwrapRedisReplies(await pipeline.exec(), 'Redis pipeline DEL was aborted');
};
