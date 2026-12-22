import { beforeEach, describe, expect, it } from 'vitest';

import {
  buildLobeBaseAuthorizeUrl,
  clearLobeBaseOAuthResult,
  consumeLobeBaseRedirectTx,
  generateLobeBasePKCEParams,
  LOBEBASE_OAUTH_MESSAGE_TYPE,
  persistLobeBaseOAuthResult,
  readLobeBaseOAuthResult,
  resolveLobeBaseOAuthHandoffPayload,
  sanitizeReturnPath,
  saveLobeBaseRedirectTx,
} from './pkce';

describe('LobeBaseOAuth PKCE helpers', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it('generates RFC 7636 S256 PKCE parameters and state', async () => {
    const params = await generateLobeBasePKCEParams();

    expect(params.codeVerifier).toMatch(/^[\w-]{43}$/);
    expect(params.codeChallenge).toMatch(/^[\w-]{43}$/);
    expect(params.state).toMatch(/^[\w-]{32}$/);
    expect(params.codeChallenge).not.toBe(params.codeVerifier);
  });

  it('builds the LobeBase authorize URL with required OAuth PKCE query params', () => {
    const url = new URL(
      buildLobeBaseAuthorizeUrl({
        authorizeBaseUrl: 'https://lobebase.com/',
        callbackUrl: 'https://my-lobe.example.com/oauth/callback/lobebase',
        codeChallenge: 'challenge-123',
        state: 'state-456',
      }),
    );

    expect(url.origin).toBe('https://lobebase.com');
    expect(url.pathname).toBe('/oauth/authorize');
    expect(url.searchParams.get('callback_url')).toBe(
      'https://my-lobe.example.com/oauth/callback/lobebase',
    );
    expect(url.searchParams.get('code_challenge')).toBe('challenge-123');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('state')).toBe('state-456');
    expect(url.searchParams.get('app_name')).toBe('LobeHub');
  });

  it('persists, reads, and clears localStorage handoff payloads', () => {
    const payload = {
      code: 'lbc_1',
      state: 'state_1',
      type: LOBEBASE_OAUTH_MESSAGE_TYPE,
    } as const;

    expect(persistLobeBaseOAuthResult(payload)).toBe(true);
    expect(readLobeBaseOAuthResult('state_1')).toEqual(payload);

    clearLobeBaseOAuthResult('state_1');
    expect(readLobeBaseOAuthResult('state_1')).toBeNull();
  });

  it('rejects malformed handoff payloads', () => {
    expect(resolveLobeBaseOAuthHandoffPayload(null)).toBeNull();
    expect(resolveLobeBaseOAuthHandoffPayload({ type: 'OTHER', code: 'x', state: 'y' })).toBeNull();
    expect(
      resolveLobeBaseOAuthHandoffPayload({ type: LOBEBASE_OAUTH_MESSAGE_TYPE, code: 'x' }),
    ).toBeNull();
  });

  it('consumes a same-tab redirect transaction exactly once including workspaceId', () => {
    const tx = {
      callbackUrl: 'https://my-lobe.example.com/oauth/callback/lobebase',
      codeVerifier: 'v'.repeat(43),
      returnPath: '/acme/chat?topic=1',
      state: 'state_redirect_1',
      workspaceId: 'ws_acme',
    };

    saveLobeBaseRedirectTx(tx);
    expect(consumeLobeBaseRedirectTx('state_redirect_1')).toEqual(tx);
    expect(consumeLobeBaseRedirectTx('state_redirect_1')).toBeNull();
  });

  it('sanitizes return paths against open redirects including backslash tricks', () => {
    expect(sanitizeReturnPath('/chat?topic=1')).toBe('/chat?topic=1');
    expect(sanitizeReturnPath('//evil.com')).toBe('/');
    expect(sanitizeReturnPath('/\\evil.com')).toBe('/');
    expect(sanitizeReturnPath('https://evil.com')).toBe('/');
  });
});
