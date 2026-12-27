import { createHmac, timingSafeEqual } from 'node:crypto';

const FORWARD_TOKEN_CONTEXT = 'lobehub:wechat-webhook';

/**
 * Bearer token a polling relay sends when it forwards iLink messages to the
 * webhook endpoint. iLink has no push mode, so every message reaching
 * `handleWebhook` comes from a relay that holds the bot token; deriving the
 * webhook token from it means only such a relay can produce it.
 *
 * Message relays outside this repository compute the same value:
 * hex(HMAC-SHA256(key = botToken, data = "lobehub:wechat-webhook")).
 */
export function deriveWechatWebhookToken(botToken: string): string {
  return createHmac('sha256', botToken).update(FORWARD_TOKEN_CONTEXT).digest('hex');
}

/** The token forwarded messages must carry: an explicit one, else the derived one. */
export function resolveWechatWebhookToken(config: {
  botToken: string;
  webhookToken?: string;
}): string {
  return config.webhookToken?.trim() || deriveWechatWebhookToken(config.botToken);
}

/** Check an `Authorization: Bearer <token>` header in constant time. */
export function isAuthorizedWebhookRequest(request: Request, expectedToken: string): boolean {
  const header = request.headers.get('authorization');
  if (!header?.startsWith('Bearer ')) return false;
  const actual = Buffer.from(header.slice('Bearer '.length).trim());
  const expected = Buffer.from(expectedToken);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
