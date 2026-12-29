import { createPrivateKey, sign } from 'node:crypto';
import { connect } from 'node:http2';

import type { ApnsEnvironment } from '@lobechat/types';

import { getApnsEnv } from '@/envs/apns';

const APNS_ORIGINS: Record<ApnsEnvironment, string> = {
  production: 'https://api.push.apple.com',
  sandbox: 'https://api.sandbox.push.apple.com',
};

const REQUEST_TIMEOUT_MS = 10_000;
/** APNs rejects a provider token older than an hour, and one re-signed too often. */
const PROVIDER_TOKEN_TTL_MS = 50 * 60 * 1000;

/** Rejections after which the device token never works again. */
const DEAD_TOKEN_REASONS = new Set(['BadDeviceToken', 'ExpiredToken', 'Unregistered']);

export interface ApnsConfig {
  keyId: string;
  privateKey: string;
  teamId: string;
}

export interface ApnsAlert {
  environment: ApnsEnvironment;
  /**
   * When APNs stops trying to deliver it, in epoch seconds; 0 tries once and keeps nothing.
   * Absent leaves it to APNs.
   */
  expiration?: number;
  payload: Record<string, unknown>;
  /** Defaults to `alert`. `voip` needs the app's `.voip` topic. */
  pushType?: 'alert' | 'voip';
  token: string;
  /** Bundle id of the receiving app. */
  topic: string;
}

export interface ApnsResult {
  /** True when the device token should be forgotten. */
  deadToken: boolean;
  ok: boolean;
  /** APNs' rejection code; never contains the token. */
  reason?: string;
}

/** The server's APNs credentials, or `undefined` when they are not configured. */
export const getApnsConfig = (): ApnsConfig | undefined => {
  const { APNS_KEY_ID, APNS_PRIVATE_KEY, APNS_TEAM_ID } = getApnsEnv();
  if (!APNS_KEY_ID || !APNS_PRIVATE_KEY || !APNS_TEAM_ID) return undefined;

  return {
    keyId: APNS_KEY_ID,
    privateKey: APNS_PRIVATE_KEY.replaceAll('\\n', '\n'),
    teamId: APNS_TEAM_ID,
  };
};

let cachedToken: { expiresAt: number; keyId: string; value: string } | undefined;

const getProviderToken = ({ keyId, privateKey, teamId }: ApnsConfig): string => {
  const now = Date.now();
  if (cachedToken?.keyId === keyId && cachedToken.expiresAt > now) return cachedToken.value;

  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const input = `${encode({ alg: 'ES256', kid: keyId })}.${encode({ iat: Math.floor(now / 1000), iss: teamId })}`;
  const signature = sign('sha256', Buffer.from(input), {
    dsaEncoding: 'ieee-p1363',
    key: createPrivateKey(privateKey),
  }).toString('base64url');

  const value = `${input}.${signature}`;
  cachedToken = { expiresAt: now + PROVIDER_TOKEN_TTL_MS, keyId, value };
  return value;
};

const parseReason = (body: string): string => {
  try {
    const { reason } = JSON.parse(body) as { reason?: unknown };
    return typeof reason === 'string' ? reason : 'unknown';
  } catch {
    return 'unknown';
  }
};

/** Send one alert directly to APNs. A network failure resolves as a failed result. */
export const sendApnsAlert = async (config: ApnsConfig, alert: ApnsAlert): Promise<ApnsResult> => {
  const authorization = `bearer ${getProviderToken(config)}`;
  const client = connect(APNS_ORIGINS[alert.environment]);

  try {
    return await new Promise<ApnsResult>((resolve) => {
      const fail = (reason: string) => resolve({ deadToken: false, ok: false, reason });

      client.on('error', () => fail('transport'));
      const request = client.request({
        ':method': 'POST',
        ':path': `/3/device/${alert.token}`,
        'apns-priority': '10',
        'apns-push-type': alert.pushType ?? 'alert',
        'apns-topic': alert.topic,
        authorization,
        'content-type': 'application/json',
        ...(alert.expiration !== undefined && { 'apns-expiration': String(alert.expiration) }),
      });

      let body = '';
      let status = 0;
      request.setEncoding('utf8');
      request.setTimeout(REQUEST_TIMEOUT_MS, () => fail('timeout'));
      request.on('response', (headers) => {
        status = Number(headers[':status']);
      });
      request.on('data', (chunk: string) => {
        body += chunk;
      });
      request.on('error', () => fail('transport'));
      request.on('end', () => {
        if (status === 200) return resolve({ deadToken: false, ok: true });
        const reason = parseReason(body);
        resolve({ deadToken: DEAD_TOKEN_REASONS.has(reason), ok: false, reason });
      });
      request.end(JSON.stringify(alert.payload));
    });
  } finally {
    client.destroy();
  }
};
