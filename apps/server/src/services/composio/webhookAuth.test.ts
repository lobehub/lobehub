import { createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  COMPOSIO_WEBHOOK_TOLERANCE_SECONDS,
  decodeComposioWebhookSecret,
  verifyComposioWebhookSignature,
} from './webhookAuth';

const SECRET_RAW = 'dGhpcy1pcy1hLXRlc3Qtd2ViaG9vay1zZWNyZXQ=';
const SECRET = `whsec_${SECRET_RAW}`;
const NOW = 1_766_000_000_000; // fixed clock, seconds = 1_766_000_000

const sign = ({
  body,
  id = 'msg_1',
  secret = SECRET,
  timestamp = Math.floor(NOW / 1000),
}: {
  body: string;
  id?: string;
  secret?: string;
  timestamp?: number;
}) =>
  createHmac('sha256', decodeComposioWebhookSecret(secret))
    .update(`${id}.${timestamp}.${body}`)
    .digest('base64');

const verify = (overrides: Partial<Parameters<typeof verifyComposioWebhookSignature>[0]> = {}) => {
  const rawBody = overrides.rawBody ?? JSON.stringify({ data: { id: 'ca_1' }, type: 'connected_account.updated' });
  const timestamp = overrides.timestamp ?? String(Math.floor(NOW / 1000));

  return verifyComposioWebhookSignature({
    now: NOW,
    rawBody,
    secret: SECRET,
    signature: `v1,${sign({ body: rawBody })}`,
    timestamp,
    webhookId: 'msg_1',
    ...overrides,
  });
};

describe('verifyComposioWebhookSignature', () => {
  it('accepts a delivery signed with the subscription secret', () => {
    expect(verify()).toBe(true);
  });

  it('accepts any v1 entry when a secret is rotating', () => {
    const rawBody = JSON.stringify({ data: { id: 'ca_1' } });

    expect(
      verifyComposioWebhookSignature({
        now: NOW,
        rawBody,
        secret: SECRET,
        signature: `v1,${Buffer.from('nope').toString('base64')} v1,${sign({ body: rawBody })}`,
        timestamp: String(Math.floor(NOW / 1000)),
        webhookId: 'msg_1',
      }),
    ).toBe(true);
  });

  it('rejects a tampered body', () => {
    const rawBody = JSON.stringify({ data: { id: 'ca_1' } });

    expect(verify({ rawBody, signature: `v1,${sign({ body: '{"data":{"id":"ca_2"}}' })}` })).toBe(
      false,
    );
  });

  it('rejects a delivery older than the replay window', () => {
    const stale = Math.floor(NOW / 1000) - COMPOSIO_WEBHOOK_TOLERANCE_SECONDS - 1;
    const rawBody = JSON.stringify({ data: { id: 'ca_1' } });

    expect(
      verify({
        rawBody,
        signature: `v1,${sign({ body: rawBody, timestamp: stale })}`,
        timestamp: String(stale),
      }),
    ).toBe(false);
  });

  it('rejects a signature made with another secret', () => {
    const other = 'd3Jvbmctc2VjcmV0LWZvci10aGUtdGVzdA==';

    const body = JSON.stringify({ data: { id: 'ca_1' }, type: 'connected_account.updated' });

    expect(verify({ signature: `v1,${sign({ body, secret: `whsec_${other}` })}` })).toBe(false);
  });

  it('rejects a missing header or an unsigned delivery', () => {
    expect(verify({ signature: undefined })).toBe(false);
    expect(verify({ timestamp: undefined })).toBe(false);
    expect(verify({ webhookId: undefined })).toBe(false);
    expect(verify({ secret: '' })).toBe(false);
  });

  it('rejects a non-numeric timestamp', () => {
    expect(verify({ timestamp: 'soon' })).toBe(false);
  });
});

describe('decodeComposioWebhookSecret', () => {
  it('strips the whsec_ prefix and base64-decodes the key', () => {
    expect(decodeComposioWebhookSecret(SECRET).toString()).toBe('this-is-a-test-webhook-secret');
  });

  it('uses a prefix-less plain secret verbatim', () => {
    expect(decodeComposioWebhookSecret('plain-secret').toString()).toBe('plain-secret');
  });
});
