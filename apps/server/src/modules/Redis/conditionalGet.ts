import { createHash } from 'node:crypto';

/**
 * SHA-1 (hex) of a stored string value, equal to what Redis computes with `redis.sha1hex` over the
 * same UTF-8 bytes. Pass it as {@link ConditionalGetRequest.knownHash} to skip re-downloading the
 * value while Redis still holds it.
 */
export const hashRedisValue = (value: string) => createHash('sha1').update(value).digest('hex');

export interface ConditionalGetRequest {
  key: string;
  /**
   * {@link hashRedisValue} of the copy the caller already holds. While the key still holds that
   * value, its result is `unchanged` and the value is not sent. Omit it to download the value.
   */
  knownHash?: string;
}

export type ConditionalGetResult =
  | { status: 'missing' }
  | { hash: string; status: 'unchanged' }
  | { hash: string; status: 'changed'; value: string };

export interface ConditionalGetResponse {
  /**
   * True when the script could not run and the read fell back to `MGET` (plus a best-effort
   * `EXPIRE`). Values are still current, but an `unchanged` result never appears and a renewal is
   * not confirmed, so callers relying on a confirmed TTL must not trust it.
   */
  degraded: boolean;
  /** One result per request, in request order. */
  results: ConditionalGetResult[];
}

export interface ConditionalGetOptions {
  /** Renews every key that exists to this TTL in the same atomic step. */
  expireSeconds?: number;
}

/** The commands a conditional read needs; both the Redis provider and a raw ioredis client fit. */
export interface ConditionalGetClient {
  eval: (script: string, numkeys: number, ...args: (string | number)[]) => Promise<unknown>;
  mget: (...keys: string[]) => Promise<(string | null)[]>;
  pipeline: () => {
    exec: () => Promise<unknown>;
    expire: (key: string, seconds: number) => unknown;
  };
}

/**
 * Per key: 0 when it does not exist, 1 when it still holds the value hashed in its ARGV slot,
 * otherwise the value. Hashing runs only for keys whose caller sent a hash.
 * KEYS: the keys. ARGV[1]: TTL seconds to renew existing keys to, or ''. ARGV[i + 1]: known
 * SHA-1 of KEYS[i], or ''.
 */
const GET_MANY_IF_CHANGED_SCRIPT = `local result = {}
for i, key in ipairs(KEYS) do
  local value = redis.call('GET', key)
  if not value then
    result[i] = 0
  else
    if ARGV[1] ~= '' then redis.call('EXPIRE', key, ARGV[1]) end
    local known = ARGV[i + 1]
    if known ~= '' and redis.sha1hex(value) == known then
      result[i] = 1
    else
      result[i] = value
    end
  end
end
return result`;

const toResult = (request: ConditionalGetRequest, reply: unknown): ConditionalGetResult => {
  if (reply === 0 || reply === null) return { status: 'missing' };
  if (reply === 1) return { hash: request.knownHash!, status: 'unchanged' };
  const value = String(reply);
  return { hash: hashRedisValue(value), status: 'changed', value };
};

/**
 * Redis answered and refused the command (a `ReplyError`, such as a script error or WRONGTYPE),
 * as opposed to a timeout or a lost connection: Redis itself is reachable.
 */
export const isRedisReplyError = (error: unknown) =>
  error instanceof Error && error.name === 'ReplyError';

/**
 * Reads string keys without re-downloading the values the caller already holds: Redis compares
 * each stored value with the caller's hash and sends only those that differ. Built for large
 * values that rarely change, such as config blobs or write-once snapshots, where a plain
 * `GET`/`MGET` re-sends hundreds of KB per read. One round trip for any number of keys.
 *
 * If Redis rejects the script itself (a `ReplyError`, for example a Redis without
 * `redis.sha1hex`), it falls back to `MGET` and reports `degraded`. Transport failures such as
 * a command timeout propagate instead: a second command would only wait out the same outage.
 */
export const getManyIfChanged = async (
  client: ConditionalGetClient,
  requests: ConditionalGetRequest[],
  options: ConditionalGetOptions = {},
): Promise<ConditionalGetResponse> => {
  if (!requests.length) return { degraded: false, results: [] };
  const keys = requests.map((request) => request.key);
  const ttl = options.expireSeconds ?? '';
  let replies: unknown[];
  try {
    replies = (await client.eval(
      GET_MANY_IF_CHANGED_SCRIPT,
      keys.length,
      ...keys,
      ttl,
      ...requests.map((request) => request.knownHash ?? ''),
    )) as unknown[];
  } catch (error) {
    if (!isRedisReplyError(error)) throw error;
    console.warn('[redis] conditional read script failed; using MGET:', error);
    const values = await client.mget(...keys);
    if (options.expireSeconds !== undefined) {
      const pipeline = client.pipeline();
      keys.forEach((key, index) => {
        if (values[index] !== null) pipeline.expire(key, options.expireSeconds!);
      });
      await pipeline.exec().catch(() => undefined);
    }
    return {
      degraded: true,
      results: requests.map((request, index) =>
        toResult({ key: request.key }, values[index] ?? null),
      ),
    };
  }
  return {
    degraded: false,
    results: requests.map((request, index) => toResult(request, replies[index])),
  };
};
