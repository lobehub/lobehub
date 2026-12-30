import { promisify } from 'node:util';
import { zstdCompress, zstdDecompress } from 'node:zlib';

import pMap from 'p-map';

import { getRedisConfig } from '@/envs/redis';
import { RedisKeys } from '@/server/modules/Redis';

import { getPatientRedisServiceClient, getRedisServiceClient } from './client';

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

/**
 * Entries decoded at once. A long run has thousands of entries, and each
 * decode is a zstd decompress plus a JSON parse.
 */
const DECODE_CONCURRENCY = 8;

/** KEYS[1] = log; ARGV[1] = key ttl; ARGV[2] = entry */
const APPEND_SCRIPT = `
redis.call('RPUSH', KEYS[1], ARGV[2])
redis.call('EXPIRE', KEYS[1], ARGV[1])
return 1
`;

/**
 * KEYS[1] = log; ARGV[1] = first index; ARGV[2] = last index. Replies with the
 * page followed by the list's length as of that page, in one atomic call, so the
 * last page also settles whether the list was deleted while it was paged.
 */
const READ_SCRIPT = `
local page = redis.call('LRANGE', KEYS[1], ARGV[1], ARGV[2])
page[#page + 1] = tostring(redis.call('LLEN', KEYS[1]))
return page
`;

const keyOf = (operationId: string) => RedisKeys.agentTrace.heteroLog(operationId);

/**
 * Runs a Redis call and rethrows a failure as a bare message. An ioredis
 * `ReplyError` carries `command.args`, which for an append is the whole
 * base64 payload of the user's conversation; a caller that logs the error
 * object, or its `cause`, would write that content (and its size) to the logs.
 * So the original error is deliberately not kept as the cause.
 */
const scrubbed = async <T>(call: () => Promise<T>): Promise<T> => {
  let message: string;
  try {
    return await call();
  } catch (e) {
    message = e instanceof Error ? e.message : String(e);
  }
  // Thrown outside the catch on purpose: inside it, the `preserve-caught-error`
  // lint rule autofixes the original error back on as the cause.
  throw new Error(message);
};

// Base64 because the provider hands `eval` replies back as UTF-8 strings,
// which would corrupt the compressed bytes.
const encode = async (events: readonly unknown[]) =>
  (await compress(Buffer.from(JSON.stringify(events)))).toString('base64');

/**
 * A decode failure's own message quotes the bytes it choked on (`Unexpected
 * token ... in JSON at ...`), which are the user's conversation, so it is
 * replaced with a fixed one.
 */
const decode = async <T>(entry: string): Promise<T[]> => {
  try {
    return JSON.parse((await decompress(Buffer.from(entry, 'base64'))).toString()) as T[];
  } catch {
    throw new Error('trace log entry is corrupt');
  }
};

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

    const entry = await encode(events);
    await scrubbed(() => redis.eval(APPEND_SCRIPT, 1, keyOf(operationId), KEY_TTL_SECONDS, entry));
  },

  /**
   * Every event appended for `operationId`, oldest first (empty when none).
   *
   * `patient` reads on a connection with a longer command timeout that the
   * scope's circuit does not gate; for the one read per run that must not be
   * lost to the append path's latency budget (see `getPatientRedisServiceClient`).
   *
   * @throws when Redis is unavailable, a read fails, or the log got shorter
   * while it was read (a concurrent finish deleted it, so the pages are a
   * truncated trace). A log that merely grew is read as it was.
   */
  async read<T>(operationId: string, options?: { patient?: boolean }): Promise<T[]> {
    const redis = await (options?.patient
      ? getPatientRedisServiceClient('agentTrace')
      : getClient());
    if (!redis) throw new Error('Redis is unavailable to read a trace log');

    const entries: string[] = [];
    let length = 0;
    for (let start = 0; ; start += READ_PAGE) {
      const reply = await scrubbed(() =>
        redis.eval<string[]>(READ_SCRIPT, 1, keyOf(operationId), start, start + READ_PAGE - 1),
      );
      const page = reply.slice(0, -1);
      length = Number(reply.at(-1));
      entries.push(...page);
      if (page.length < READ_PAGE) break;
    }

    // Paging is not atomic: a finish for the same run (a redelivery, or a second
    // instance) can DEL the list between pages, and the short page that ends the
    // loop would then pass for the end of the log. The last page reports the
    // length in the same call, so only a list that shrank below what was read
    // is a truncated trace; an append that landed meanwhile is not a loss.
    if (length < entries.length)
      throw new Error(
        `Trace log changed while it was read (read ${entries.length}, now ${length})`,
      );

    return (
      await pMap(entries, (entry) => decode<T>(entry), { concurrency: DECODE_CONCURRENCY })
    ).flat();
  },

  /**
   * Deletes the run's log.
   *
   * @throws when Redis is unavailable or the delete fails
   */
  async remove(operationId: string): Promise<void> {
    const redis = await getClient();
    if (!redis) throw new Error('Redis is unavailable to delete a trace log');

    await scrubbed(() => redis.del(keyOf(operationId)));
  },
};
