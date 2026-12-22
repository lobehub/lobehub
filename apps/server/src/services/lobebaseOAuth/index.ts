import debug from 'debug';

const log = debug('lobe-server:lobebase-oauth');

export const DEFAULT_LOBEBASE_OAUTH_BASE_URL = 'https://lobebase.com';

const LOBEBASE_OAUTH_KEYS_PATH = '/api/oauth/keys';
const EXCHANGE_TIMEOUT_MS = 15_000;

export interface ExchangeLobeBaseOAuthCodeInput {
  baseUrl?: string;
  callbackUrl: string;
  code: string;
  codeVerifier: string;
  fetchFn?: typeof fetch;
}

export interface ExchangeLobeBaseOAuthCodeResult {
  key: string;
  keyId?: string;
  keyName?: string;
  organizationId?: string;
  organizationName?: string;
}

export class LobeBaseOAuthExchangeError extends Error {
  readonly description?: string;
  readonly errorCode: string;
  readonly status: number;

  constructor(params: { description?: string; errorCode: string; status: number }) {
    super(params.description || params.errorCode);
    this.name = 'LobeBaseOAuthExchangeError';
    this.errorCode = params.errorCode;
    this.description = params.description;
    this.status = params.status;
  }
}

/**
 * Resolves the LobeBase web origin used for OAuth authorization and key exchange.
 * Only accepts http/https URLs without embedded credentials and strips trailing slashes.
 */
export const resolveLobeBaseOAuthBaseUrl = (raw?: string): string => {
  const trimmed = raw?.trim();
  if (!trimmed) return DEFAULT_LOBEBASE_OAUTH_BASE_URL;

  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
      parsed.username ||
      parsed.password
    ) {
      log(
        'Ignoring invalid LOBEBASE_OAUTH_BASE_URL (%s); falling back to %s',
        parsed.protocol,
        DEFAULT_LOBEBASE_OAUTH_BASE_URL,
      );
      return DEFAULT_LOBEBASE_OAUTH_BASE_URL;
    }

    return parsed.origin;
  } catch {
    log(
      'Ignoring malformed LOBEBASE_OAUTH_BASE_URL; falling back to %s',
      DEFAULT_LOBEBASE_OAUTH_BASE_URL,
    );
    return DEFAULT_LOBEBASE_OAUTH_BASE_URL;
  }
};

/**
 * Exchanges a one-time LobeBase OAuth PKCE authorization code for a newly minted Gateway API key.
 * Runs server-side so the plaintext key can be encrypted directly into provider keyVaults.
 */
export const exchangeLobeBaseOAuthCode = async ({
  baseUrl,
  callbackUrl,
  code,
  codeVerifier,
  fetchFn = fetch,
}: ExchangeLobeBaseOAuthCodeInput): Promise<ExchangeLobeBaseOAuthCodeResult> => {
  const origin = resolveLobeBaseOAuthBaseUrl(baseUrl);
  const endpoint = `${origin}${LOBEBASE_OAUTH_KEYS_PATH}`;

  log('Exchanging LobeBase OAuth code at %s', endpoint);

  let response: Response;
  try {
    response = await fetchFn(endpoint, {
      body: JSON.stringify({
        callback_url: callbackUrl,
        code,
        code_verifier: codeVerifier,
      }),
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
      },
      method: 'POST',
      signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS),
    });
  } catch (error) {
    log(
      'Failed to reach LobeBase OAuth endpoint: %s',
      error instanceof Error ? error.message : String(error),
    );
    throw new LobeBaseOAuthExchangeError({
      description: error instanceof Error ? error.message : 'Failed to reach LobeBase',
      errorCode: 'upstream_unreachable',
      status: 502,
    });
  }

  const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;

  if (!response.ok) {
    const errorCode = typeof data?.error === 'string' ? data.error : 'exchange_failed';
    log('LobeBase OAuth exchange rejected: status=%d error=%s', response.status, errorCode);
    throw new LobeBaseOAuthExchangeError({
      description:
        typeof data?.error_description === 'string'
          ? data.error_description
          : `LobeBase rejected the authorization exchange (${response.status})`,
      errorCode,
      status: response.status,
    });
  }

  if (!data || typeof data.key !== 'string' || !data.key.trim()) {
    log('LobeBase OAuth exchange returned empty key payload');
    throw new LobeBaseOAuthExchangeError({
      description: 'LobeBase returned an invalid API key response',
      errorCode: 'invalid_response',
      status: 502,
    });
  }

  const result: ExchangeLobeBaseOAuthCodeResult = {
    key: data.key,
    keyId: typeof data.key_id === 'string' ? data.key_id : undefined,
    keyName: typeof data.key_name === 'string' ? data.key_name : undefined,
    organizationId: typeof data.organization_id === 'string' ? data.organization_id : undefined,
    organizationName:
      typeof data.organization_name === 'string' ? data.organization_name : undefined,
  };

  log(
    'LobeBase OAuth exchange succeeded: keyId=%s organizationId=%s',
    result.keyId ?? 'unknown',
    result.organizationId ?? 'unknown',
  );

  return result;
};
