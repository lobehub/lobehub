import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Replay window: a delivery older than this is refused. Composio retries with a
 * fresh timestamp, so a legitimate redelivery still lands; only a captured
 * request replayed later is dropped.
 */
export const COMPOSIO_WEBHOOK_TOLERANCE_SECONDS = 5 * 60;

const HEADER_ID = 'webhook-id';
const HEADER_SIGNATURE = 'webhook-signature';
const HEADER_TIMESTAMP = 'webhook-timestamp';

export interface VerifyComposioWebhookParams {
  /** `now` in milliseconds; injectable so the check is testable. */
  now?: number;
  /** The exact bytes received: re-serializing the JSON breaks the signature. */
  rawBody: string;
  /** Signing secret of the webhook subscription (`whsec_…`, base64 payload). */
  secret: string;
  signature: string | undefined;
  timestamp: string | undefined;
  webhookId: string | undefined;
}

/**
 * The HMAC key of a Standard-Webhooks secret: the `whsec_` prefix is not part of
 * the key, and the remainder is base64. Secrets pasted without the prefix (or as
 * raw text) are used verbatim, so a hand-rolled setup still verifies.
 */
export const decodeComposioWebhookSecret = (secret: string): Buffer => {
  const raw = secret.startsWith('whsec_') ? secret.slice('whsec_'.length) : secret;
  const decoded = Buffer.from(raw, 'base64');

  return decoded.length >= 16 ? decoded : Buffer.from(raw, 'utf8');
};

/**
 * Verifies a Composio webhook delivery (Standard Webhooks / Svix scheme).
 *
 * Use when:
 * - a request arrives on the Composio webhook ingress and its payload will be
 *   written to a connector row
 *
 * Expects:
 * - the raw body, before any parsing
 * - the `webhook-id` / `webhook-timestamp` / `webhook-signature` headers
 *
 * Returns:
 * - `true` only for a body whose `v1` signature matches and whose timestamp is
 *   inside the replay window; `false` for anything else, including a missing
 *   header, so a caller answers 401 without touching the database
 */
export const verifyComposioWebhookSignature = (params: VerifyComposioWebhookParams): boolean => {
  const { rawBody, secret, signature, timestamp, webhookId } = params;
  if (!secret || !signature || !timestamp || !webhookId) return false;

  const timestampSeconds = Number(timestamp);
  if (!Number.isFinite(timestampSeconds)) return false;

  const nowSeconds = Math.floor((params.now ?? Date.now()) / 1000);
  if (Math.abs(nowSeconds - timestampSeconds) > COMPOSIO_WEBHOOK_TOLERANCE_SECONDS) return false;

  const expected = createHmac('sha256', decodeComposioWebhookSecret(secret))
    .update(`${webhookId}.${timestampSeconds}.${rawBody}`)
    .digest();

  // A delivery may carry several signatures while a secret is rotated: any
  // matching `v1` entry accepts it.
  return signature.split(' ').some((entry) => {
    const [version, value] = entry.split(',');
    if (version !== 'v1' || !value) return false;

    const given = Buffer.from(value, 'base64');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
};

export const COMPOSIO_WEBHOOK_HEADERS = {
  id: HEADER_ID,
  signature: HEADER_SIGNATURE,
  timestamp: HEADER_TIMESTAMP,
} as const;
