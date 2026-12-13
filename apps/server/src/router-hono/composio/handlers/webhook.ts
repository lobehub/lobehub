import debug from 'debug';
import type { Context } from 'hono';

import { getServerDB } from '@/database/core/db-adaptor';
import { composioEnv } from '@/envs/composio';
import { completeComposioConnection } from '@/server/services/composio/completion';
import {
  COMPOSIO_WEBHOOK_HEADERS,
  verifyComposioWebhookSignature,
} from '@/server/services/composio/webhookAuth';

const log = debug('lobe-server:composio:webhook');

const ACCOUNT_ID_PATTERN = /^ca_[\w-]+$/;

/**
 * The connected account a delivery is about. Composio's connected-account
 * events carry it under `data.id`; older/trigger payloads may nest it or use a
 * snake_case key, so every place it has been seen is checked and the value must
 * look like an account id before it is used as a database lookup key.
 */
const pickConnectedAccountId = (payload: Record<string, any>): string | undefined => {
  const candidates = [
    payload?.data?.id,
    payload?.data?.connected_account_id,
    payload?.data?.connectedAccountId,
    payload?.metadata?.connected_account_id,
    payload?.connected_account_id,
  ];

  return candidates.find(
    (candidate): candidate is string => typeof candidate === 'string' && ACCOUNT_ID_PATTERN.test(candidate),
  );
};

const isConnectedAccountEvent = (payload: Record<string, any>): boolean => {
  const type = typeof payload?.type === 'string' ? payload.type : '';
  if (!type) return true;
  return type.includes('connected_account') || type.includes('connected-account');
};

/**
 * Composio webhook ingress (`POST /api/composio/webhook`).
 *
 * Why it exists: the popup flow is not the only way an authorization finishes.
 * A user can authorize in another tab, on a phone, or after our page is gone, and
 * the popup-close poll then never runs — the account is ACTIVE at Composio while
 * our row stays PENDING for good. This delivery turns that into a status write
 * from the server, once, whoever is looking.
 *
 * Order matters: the signature is verified over the raw bytes before the payload
 * is parsed or the database is touched, and the write itself re-reads the account
 * from Composio, so a delivery can only ever move a row to the state Composio
 * reports.
 */
export const composioWebhook = async (c: Context): Promise<Response> => {
  const secret = composioEnv.COMPOSIO_WEBHOOK_SECRET;
  if (!secret) return c.json({ error: 'Composio webhook is not configured' }, 503);

  const rawBody = await c.req.text();
  const verified = verifyComposioWebhookSignature({
    rawBody,
    secret,
    signature: c.req.header(COMPOSIO_WEBHOOK_HEADERS.signature),
    timestamp: c.req.header(COMPOSIO_WEBHOOK_HEADERS.timestamp),
    webhookId: c.req.header(COMPOSIO_WEBHOOK_HEADERS.id),
  });
  if (!verified) return c.json({ error: 'invalid signature' }, 401);

  let payload: Record<string, any>;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return c.json({ error: 'invalid payload' }, 400);
  }

  if (!isConnectedAccountEvent(payload)) {
    // Trigger deliveries (a new mail, an issue created) share this endpoint when
    // the subscription carries both; they are not ours.
    return c.json({ ignored: 'not-a-connected-account-event', ok: true });
  }

  const accountId = pickConnectedAccountId(payload);
  if (!accountId) {
    log('delivery %o has no connected account id', payload?.type);
    return c.json({ ignored: 'no-connected-account-id', ok: true });
  }

  try {
    const db = await getServerDB();
    const result = await completeComposioConnection(db, accountId);
    log('delivery %o → %o', payload?.type, result);

    // `no-connector-row` is a normal race (Composio can report an account before
    // the linking request commits its row); nothing to retry, the callback or the
    // sweep covers it.
    return c.json({ ok: true, ...result });
  } catch (error) {
    // Answer 500 so the delivery is retried: the write is idempotent, so a retry
    // costs one status reconcile and never duplicates state.
    const message = error instanceof Error ? error.message : 'unknown error';
    log('delivery %o failed for %s: %O', payload?.type, accountId, error);
    return c.json({ error: message }, 500);
  }
};
