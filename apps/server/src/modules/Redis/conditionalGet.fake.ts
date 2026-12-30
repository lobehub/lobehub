import { hashRedisValue } from './conditionalGet';

/** The error ioredis raises when Redis refuses a script, which makes the read fall back to MGET. */
export const scriptRejection = (message = 'ERR unknown function sha1hex') =>
  Object.assign(new Error(message), { name: 'ReplyError' });

/**
 * Test double for the `getManyIfChanged` script over an in-memory store, for fake clients'
 * `eval`. Mirrors the Lua: 0 for a missing key, 1 for a key still holding the known value,
 * otherwise the value; renews existing keys through `expire` when a TTL is passed. The script
 * itself runs against a real Redis in `conditionalGet.realRedis.test.ts`.
 */
export const runConditionalGetScript = async (
  values: Map<string, string>,
  numkeys: number,
  args: (string | number)[],
  expire?: (key: string, seconds: number) => unknown,
) => {
  const keys = args.slice(0, numkeys) as string[];
  const [ttl, ...knownHashes] = args.slice(numkeys);
  const result: (number | string)[] = [];
  for (const [index, key] of keys.entries()) {
    const value = values.get(key);
    if (value === undefined) {
      result.push(0);
      continue;
    }
    if (ttl !== '') await expire?.(key, Number(ttl));
    const known = knownHashes[index];
    result.push(known !== '' && hashRedisValue(value) === known ? 1 : value);
  }
  return result;
};
