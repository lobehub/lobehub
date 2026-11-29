import { promisify } from 'node:util';
import { zstdCompress, zstdDecompress } from 'node:zlib';

import { getRedisConfig } from '@/envs/redis';
import { RedisKeys } from '@/server/modules/Redis';

import { getRedisServiceClient } from './client';

const getClient = () => getRedisServiceClient('agentTrace');

const compress = promisify(zstdCompress);
const decompress = promisify(zstdDecompress);

/**
 * How long a run's log outlives its last append. The run's finish deletes it;
 * this only bounds what a run that never finishes leaves behind.
 */
const KEY_TTL_SECONDS = 24 * 60 * 60;

/**
 * Entries per read. Each one is a whole ingest batch, so a page stays well
 * inside the client's one-second command timeout.
 */
const READ_PAGE = 64;

/** KEYS[1] = log; ARGV[1] = key ttl; ARGV[2] = entry */
const APPEND_SCRIPT = `
redis.call('RPUSH', KEYS[1], ARGV[2])
redis.call('EXPIRE', KEYS[1], ARGV[1])
return 1
`;

/** KEYS[1] = log; ARGV[1] = first index; ARGV[2] = last index */
const READ_SCRIPT = `return redis.call('LRANGE', KEYS[1], ARGV[1], ARGV[2])`;

const keyOf = (operationId: string) => RedisKeys.agentTrace.heteroLog(operationId);

// Base64 because the provider hands `eval` replies back as UTF-8 strings,
// which would corrupt the compressed bytes.
const encode = async (events: readonly unknown[]) =>
  (await compress(Buffer.from(JSON.stringify(events)))).toString('base64');

const decode = async <T>(entry: string): Promise<T[]> =>
  JSON.parse((await decompress(Buffer.from(entry, 'base64'))).toString()) as T[];

/**
 * What a running heterogeneous agent printed, per operation: every ingest
 * batch appended as it arrives, read back once when the run finishes.
 *
 * It replaces rewriting the run's whole trace in object storage on every
 * batch (a read and a write of a growing object, ~1 s of each batch's ack) with
 * one append. Entries are the batch as received, so a batch the CLI delivers
 * twice is stored twice; the reader drops repeats.
 *
 * Every method throws when Redis is unavailable, so a caller can tell an empty
 * log from one it could not reach.
 */
export const heteroTraceLog = {
  /** Whether this deployment has Redis at all; without it there is no log to keep. */
  configured: (): boolean => getRedisConfig().enabled,

  /**
   * Appends one batch of events.
   *
   * @throws when Redis is unavailable or the write fails
   */
  async append(operationId: string, events: readonly unknown[]): Promise<void> {
    const redis = await getClient();
    if (!redis) throw new Error('Redis is unavailable to append a trace batch');

    await redis.eval(APPEND_SCRIPT, 1, keyOf(operationId), KEY_TTL_SECONDS, await encode(events));
  },

  /**
   * Every event appended for `operationId`, oldest first (empty when none).
   *
   * @throws when Redis is unavailable or a read fails
   */
  async read<T>(operationId: string): Promise<T[]> {
    const redis = await getClient();
    if (!redis) throw new Error('Redis is unavailable to read a trace log');

    const entries: string[] = [];
    for (let start = 0; ; start += READ_PAGE) {
      const page = await redis.eval<string[]>(
        READ_SCRIPT,
        1,
        keyOf(operationId),
        start,
        start + READ_PAGE - 1,
      );
      entries.push(...page);
      if (page.length < READ_PAGE) break;
    }

    return (await Promise.all(entries.map((entry) => decode<T>(entry)))).flat();
  },

  /**
   * Deletes the run's log.
   *
   * @throws when Redis is unavailable or the delete fails
   */
  async remove(operationId: string): Promise<void> {
    const redis = await getClient();
    if (!redis) throw new Error('Redis is unavailable to delete a trace log');

    await redis.del(keyOf(operationId));
  },
};
