import { createDecipheriv, createHash, createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Decrypt Lark event body encrypted with AES-256-CBC.
 * @see https://open.larksuite.com/document/server-docs/event-subscription/event-subscription-configure-/encrypt-key-encryption-configuration-case
 */
export function decryptLarkEvent(encrypted: string, encryptKey: string): string {
  const key = createHash('sha256').update(encryptKey).digest();
  const encryptedBuffer = Buffer.from(encrypted, 'base64');
  const iv = encryptedBuffer.subarray(0, 16);
  const ciphertext = encryptedBuffer.subarray(16);
  const decipher = createDecipheriv('aes-256-cbc', key, iv);
  let decrypted = decipher.update(ciphertext, undefined, 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

const FORWARD_TOKEN_CONTEXT = 'lobehub:feishu-webhook';

/**
 * Token stamped into `header.token` of events that a long-connection
 * (WebSocket) relay forwards to the webhook endpoint when the app has no
 * Verification Token configured. Derived from the App Secret, so only a party
 * holding the app credentials can produce it.
 *
 * Message relays outside this repository compute the same value:
 * hex(HMAC-SHA256(key = appSecret, data = "lobehub:feishu-webhook")).
 */
export function deriveLarkForwardToken(appSecret: string): string {
  return createHmac('sha256', appSecret).update(FORWARD_TOKEN_CONTEXT).digest('hex');
}

/**
 * The token every event reaching `handleWebhook` must carry: the Verification
 * Token from the Lark console when configured (Lark puts it in each HTTP
 * push, and relays inject it into forwarded events), otherwise the token
 * derived from the App Secret.
 */
export function resolveLarkWebhookToken(config: {
  appSecret: string;
  verificationToken?: string;
}): string {
  // Not trimmed: relays inject the stored value verbatim, so the comparison
  // must use it verbatim too.
  return config.verificationToken || deriveLarkForwardToken(config.appSecret);
}

/** Constant-time string comparison. */
export function safeEqual(expected: string, actual: string | undefined | null): boolean {
  if (typeof actual !== 'string') return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(actual);
  return a.length === b.length && timingSafeEqual(a, b);
}
