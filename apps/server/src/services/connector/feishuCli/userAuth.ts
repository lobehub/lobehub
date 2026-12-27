import type { FeishuRegistrationBrand } from '@/server/services/bot/platforms/feishu/registration';

/**
 * Feishu / Lark user authorization for the CLI connector: the OAuth 2.0
 * device authorization grant (RFC 8628) `lark-cli auth login` uses, so no
 * redirect URI is involved. Feishu's MCP authorization server only accepts
 * allowlisted redirect URIs, which is why the connector does not use it.
 *
 * - begin: `POST {accounts}/oauth/v1/device_authorization`, client credentials
 *   as HTTP Basic, form `client_id` + `scope`.
 * - poll: `POST {accounts}/oauth/v3/token`, form `grant_type=device_code`.
 * - refresh: `POST {accounts}/oauth/v3/token`, JSON `grant_type=refresh_token`.
 */

export const FEISHU_ACCOUNTS_ORIGINS = {
  feishu: 'https://accounts.feishu.cn',
  lark: 'https://accounts.larksuite.com',
} as const satisfies Record<FeishuRegistrationBrand, string>;

const DEVICE_AUTHORIZATION_PATH = '/oauth/v1/device_authorization';
const TOKEN_PATH = '/oauth/v3/token';

/** Feishu's defaults when a token response omits them (`lark-cli` uses the same). */
const DEFAULT_ACCESS_TOKEN_SECONDS = 7200;
const DEFAULT_REFRESH_TOKEN_SECONDS = 604_800;

export interface FeishuAppCredentials {
  appId: string;
  appSecret: string;
  brand: FeishuRegistrationBrand;
}

export interface FeishuUserAuthorizationBegin {
  deviceCode: string;
  expiresIn: number;
  interval: number;
  /** Open in Feishu / Lark (or render as a QR code) to authorize. */
  url: string;
  userCode?: string;
}

export interface FeishuUserTokens {
  accessToken: string;
  /** Epoch ms. */
  expiresAt: number;
  refreshToken?: string;
  /** Epoch ms. */
  refreshTokenExpiresAt?: number;
  scope?: string;
}

export type FeishuUserAuthorizationPoll =
  | { slowDown?: boolean; status: 'pending' }
  | { status: 'success'; tokens: FeishuUserTokens }
  | { message?: string; status: 'denied' | 'expired' | 'error' };

/** A refresh the provider refused: the stored grant is gone and the user must authorize again. */
export class FeishuReauthorizationRequiredError extends Error {
  constructor(message = 'Feishu authorization expired; connect Feishu again') {
    super(message);
    this.name = 'FeishuReauthorizationRequiredError';
  }
}

const readJson = async (res: Response): Promise<Record<string, any> | null> =>
  res.json().catch(() => null);

const describe = (body: Record<string, any> | null, fallback: string) =>
  body?.error_description || body?.msg || body?.error || fallback;

export const toFeishuUserTokens = (
  body: Record<string, any>,
  now = Date.now(),
): FeishuUserTokens => {
  const expiresIn = Number(body.expires_in) || DEFAULT_ACCESS_TOKEN_SECONDS;
  const refreshExpiresIn = Number(body.refresh_token_expires_in) || DEFAULT_REFRESH_TOKEN_SECONDS;
  return {
    accessToken: body.access_token,
    expiresAt: now + expiresIn * 1000,
    ...(body.refresh_token && {
      refreshToken: body.refresh_token,
      refreshTokenExpiresAt: now + refreshExpiresIn * 1000,
    }),
    ...(body.scope && { scope: body.scope }),
  };
};

export const beginFeishuUserAuthorization = async (
  app: FeishuAppCredentials,
  scope: string,
): Promise<FeishuUserAuthorizationBegin> => {
  const basic = Buffer.from(`${app.appId}:${app.appSecret}`, 'utf8').toString('base64');
  const res = await fetch(`${FEISHU_ACCOUNTS_ORIGINS[app.brand]}${DEVICE_AUTHORIZATION_PATH}`, {
    body: new URLSearchParams({ client_id: app.appId, scope }).toString(),
    headers: {
      'Authorization': `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    method: 'POST',
  });
  const body = await readJson(res);
  const url = body?.verification_uri_complete || body?.verification_uri;
  if (!body?.device_code || !url)
    throw new Error(`Feishu authorization failed: ${describe(body, `HTTP ${res.status}`)}`);

  return {
    deviceCode: body.device_code,
    expiresIn: Number(body.expires_in) || 240,
    interval: Number(body.interval) || 5,
    url,
    ...(body.user_code && { userCode: body.user_code }),
  };
};

export const pollFeishuUserAuthorization = async (
  app: FeishuAppCredentials,
  deviceCode: string,
): Promise<FeishuUserAuthorizationPoll> => {
  const res = await fetch(`${FEISHU_ACCOUNTS_ORIGINS[app.brand]}${TOKEN_PATH}`, {
    body: new URLSearchParams({
      client_id: app.appId,
      client_secret: app.appSecret,
      device_code: deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    }).toString(),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    method: 'POST',
  });
  // RFC 8628: pending / slow_down / denied come back as HTTP 400 with a JSON body.
  const body = await readJson(res);
  if (!body) return { message: `HTTP ${res.status}`, status: 'error' };

  if (!body.error && body.access_token)
    return { status: 'success', tokens: toFeishuUserTokens(body) };

  switch (body.error) {
    case 'authorization_pending': {
      return { status: 'pending' };
    }
    case 'slow_down': {
      return { slowDown: true, status: 'pending' };
    }
    case 'access_denied': {
      return { message: describe(body, 'Authorization denied'), status: 'denied' };
    }
    case 'expired_token':
    case 'invalid_grant': {
      return { message: describe(body, 'Authorization expired'), status: 'expired' };
    }
    default: {
      return { message: describe(body, 'Unknown error'), status: 'error' };
    }
  }
};

export const refreshFeishuUserToken = async (
  app: FeishuAppCredentials,
  refreshToken: string,
): Promise<FeishuUserTokens> => {
  const res = await fetch(`${FEISHU_ACCOUNTS_ORIGINS[app.brand]}${TOKEN_PATH}`, {
    body: JSON.stringify({
      client_id: app.appId,
      client_secret: app.appSecret,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    }),
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    method: 'POST',
  });
  const body = await readJson(res);

  if (body && !body.error && body.access_token) return toFeishuUserTokens(body);

  // A refused grant (revoked, expired, already rotated) needs the user again;
  // anything else (transport, 5xx) may succeed on a later attempt.
  if (body?.error === 'invalid_grant' || body?.error === 'invalid_client' || res.status === 401)
    throw new FeishuReauthorizationRequiredError();
  throw new Error(`Feishu token refresh failed: ${describe(body, `HTTP ${res.status}`)}`);
};
