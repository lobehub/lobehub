import { randomBytes } from 'node:crypto';

import { CREDS_INPUT_LINK_TTL_SECONDS, type CredsInputRequest } from '@lobechat/builtin-tool-creds';

import { RedisKeys } from '@/server/modules/Redis';

import { getRedisServiceClient } from './client';

const getClient = () => getRedisServiceClient('integrations');

export type NewCredsInputRequest = Omit<
  CredsInputRequest,
  'createdAt' | 'expiresAt' | 'submittedAt'
>;

const parse = (raw: string | null): CredsInputRequest | null => {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as CredsInputRequest;
  } catch {
    return null;
  }
};

export const credsInputRequest = {
  /**
   * Store a pending credential request for its secure-form link and return the
   * unguessable token that names it. Metadata only: the values are typed on
   * the page and saved straight to the credential store. Throws without Redis,
   * since no link could be opened then.
   */
  async issue(request: NewCredsInputRequest): Promise<{ expiresAt: number; token: string }> {
    const redis = await getClient();
    if (!redis) throw new Error('Secure form links need Redis, which is not configured');

    const token = randomBytes(24).toString('base64url');
    const createdAt = Date.now();
    const expiresAt = createdAt + CREDS_INPUT_LINK_TTL_SECONDS * 1000;
    const value: CredsInputRequest = { ...request, createdAt, expiresAt };

    await redis.set(RedisKeys.integrations.credsInputRequest(token), JSON.stringify(value), {
      ex: CREDS_INPUT_LINK_TTL_SECONDS,
    });
    return { expiresAt, token };
  },

  /** The request a link names; `null` once it expired, for an unknown token, or without Redis. */
  async read(token: string): Promise<CredsInputRequest | null> {
    const redis = await getClient();
    if (!redis) return null;

    return parse(await redis.get(RedisKeys.integrations.credsInputRequest(token)));
  },

  /**
   * Mark the request answered, keeping it until it expires so the link shows
   * that it was used instead of reading as expired. `false` when it is gone.
   */
  async markSubmitted(token: string): Promise<boolean> {
    const redis = await getClient();
    if (!redis) return false;

    const key = RedisKeys.integrations.credsInputRequest(token);
    const request = parse(await redis.get(key));
    if (!request) return false;
    if (request.submittedAt) return true;

    const result = await redis.set(key, JSON.stringify({ ...request, submittedAt: Date.now() }), {
      keepTtl: true,
      xx: true,
    });
    return result === 'OK';
  },
};
