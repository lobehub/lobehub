// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_LOBEBASE_OAUTH_BASE_URL,
  exchangeLobeBaseOAuthCode,
  LobeBaseOAuthExchangeError,
  resolveLobeBaseOAuthBaseUrl,
} from './index';

describe('resolveLobeBaseOAuthBaseUrl', () => {
  it('defaults to https://lobebase.com when omitted or empty', () => {
    expect(resolveLobeBaseOAuthBaseUrl()).toBe(DEFAULT_LOBEBASE_OAUTH_BASE_URL);
    expect(resolveLobeBaseOAuthBaseUrl('   ')).toBe(DEFAULT_LOBEBASE_OAUTH_BASE_URL);
  });

  it('normalizes valid http/https origins and strips paths or trailing slashes', () => {
    expect(resolveLobeBaseOAuthBaseUrl('https://staging.lobebase.com/')).toBe(
      'https://staging.lobebase.com',
    );
    expect(resolveLobeBaseOAuthBaseUrl('http://localhost:3000/custom')).toBe(
      'http://localhost:3000',
    );
  });

  it('falls back to default on invalid protocols, credentials, or malformed URLs', () => {
    expect(resolveLobeBaseOAuthBaseUrl('javascript:alert(1)')).toBe(
      DEFAULT_LOBEBASE_OAUTH_BASE_URL,
    );
    expect(resolveLobeBaseOAuthBaseUrl('https://user:pass@lobebase.com')).toBe(
      DEFAULT_LOBEBASE_OAUTH_BASE_URL,
    );
    expect(resolveLobeBaseOAuthBaseUrl('not-a-url')).toBe(DEFAULT_LOBEBASE_OAUTH_BASE_URL);
  });
});

describe('exchangeLobeBaseOAuthCode', () => {
  it('exchanges the authorization code and returns key metadata', async () => {
    const fetchFn = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          key: 'sk-lb-secret-123',
          key_id: 'key_1',
          key_name: 'LobeHub · my-lobe.example.com',
          organization_id: 'org_1',
          organization_name: 'Personal',
        }),
        { headers: { 'Content-Type': 'application/json' }, status: 200 },
      ),
    );

    const result = await exchangeLobeBaseOAuthCode({
      baseUrl: 'https://staging.lobebase.com/',
      callbackUrl: 'https://my-lobe.example.com/oauth/callback/lobebase',
      code: 'lbc_code_1',
      codeVerifier: 'v'.repeat(43),
      fetchFn,
    });

    expect(fetchFn).toHaveBeenCalledWith(
      'https://staging.lobebase.com/api/oauth/keys',
      expect.objectContaining({
        body: JSON.stringify({
          callback_url: 'https://my-lobe.example.com/oauth/callback/lobebase',
          code: 'lbc_code_1',
          code_verifier: 'v'.repeat(43),
        }),
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
        },
        method: 'POST',
      }),
    );

    expect(result).toEqual({
      key: 'sk-lb-secret-123',
      keyId: 'key_1',
      keyName: 'LobeHub · my-lobe.example.com',
      organizationId: 'org_1',
      organizationName: 'Personal',
    });
  });

  it('throws LobeBaseOAuthExchangeError with upstream error details on non-2xx', async () => {
    const fetchFn = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: 'invalid_grant',
          error_description: 'Authorization code expired.',
        }),
        { status: 400 },
      ),
    );

    await expect(
      exchangeLobeBaseOAuthCode({
        callbackUrl: 'https://my-lobe.example.com/oauth/callback/lobebase',
        code: 'expired',
        codeVerifier: 'v'.repeat(43),
        fetchFn,
      }),
    ).rejects.toMatchObject({
      description: 'Authorization code expired.',
      errorCode: 'invalid_grant',
      name: 'LobeBaseOAuthExchangeError',
      status: 400,
    });
  });

  it('rejects responses missing a non-empty key', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ key: '' }), { status: 200 }));

    await expect(
      exchangeLobeBaseOAuthCode({
        callbackUrl: 'https://my-lobe.example.com/oauth/callback/lobebase',
        code: 'code',
        codeVerifier: 'v'.repeat(43),
        fetchFn,
      }),
    ).rejects.toBeInstanceOf(LobeBaseOAuthExchangeError);
  });

  it('maps network errors to upstream_unreachable', async () => {
    const fetchFn = vi.fn().mockRejectedValue(new Error('network down'));

    await expect(
      exchangeLobeBaseOAuthCode({
        callbackUrl: 'https://my-lobe.example.com/oauth/callback/lobebase',
        code: 'code',
        codeVerifier: 'v'.repeat(43),
        fetchFn,
      }),
    ).rejects.toMatchObject({
      description: 'network down',
      errorCode: 'upstream_unreachable',
      status: 502,
    });
  });
});
