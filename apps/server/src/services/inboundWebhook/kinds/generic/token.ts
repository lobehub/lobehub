import { randomBytes, timingSafeEqual } from 'node:crypto';

import { appEnv } from '@/envs/app';

/** 256 random bits, URL-safe, so the key fits a header as is. */
export const generateWebhookToken = () => randomBytes(32).toString('base64url');

/**
 * The key the caller presented: `Authorization: Bearer <key>`, or `?key=<key>` for a sender that
 * can only be given a URL. A Bearer header, when sent, is the only key read, right or wrong: a
 * correct `?key=` never makes up for a wrong header, so each failure points at one place.
 */
export const presentedToken = (request: { headers: Headers; query?: URLSearchParams }) => {
  const header = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get('authorization') ?? '')?.[1];
  if (header) return header;
  return request.query?.get('key')?.trim() || undefined;
};

export const tokenMatches = (presented: string | undefined, secret: string | null) => {
  if (!presented || !secret) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
};

/**
 * The URL a caller posts to, without a key. It never changes, but a caller that sends the key as
 * `?key=` holds a URL that does: a new key means a new URL for that caller.
 */
export const genericWebhookEndpoint = (id: string) =>
  new URL(`/api/webhooks/inbound/${id}`, appEnv.APP_URL).toString();
