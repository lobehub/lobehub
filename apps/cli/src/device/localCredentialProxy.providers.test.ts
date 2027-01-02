import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  closeAllLocalCredentialProxies,
  DEFAULT_ANTIGRAVITY_CLOUD_CODE_UPSTREAM,
  DEFAULT_CODEX_CHATGPT_UPSTREAM,
  startAntigravityOAuthLocalProxy,
  startCodexChatGPTLocalProxy,
} from './localCredentialProxy';

const FUTURE = '2027-01-01T00:00:00.000Z';
const NOW = Date.parse('2026-12-28T00:00:00.000Z');
const PAST = '2026-12-01T00:00:00.000Z';

interface Seen {
  body: string;
  headers: Headers;
  method: string;
  url: string;
}

const recordingFetch = (seen: Seen[], response = () => new Response('{"ok":true}')) =>
  vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    let body = '';
    if (init?.body && typeof (init.body as ReadableStream).getReader === 'function') {
      const reader = (init.body as ReadableStream<Uint8Array>).getReader();
      const chunks: Uint8Array[] = [];
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) chunks.push(value);
      }
      body = Buffer.concat(chunks).toString('utf8');
    }
    seen.push({
      body,
      headers: new Headers(init?.headers),
      method: init?.method ?? 'GET',
      url: String(input),
    });
    return response();
  }) as unknown as typeof fetch;

describe('Codex ChatGPT local proxy', () => {
  afterEach(async () => {
    await closeAllLocalCredentialProxies();
  });

  it('refuses malformed, expired or account-less credentials before binding a port', async () => {
    const base = { accountId: 'acct_1', type: 'codex-chatgpt-local-proxy' } as const;
    await expect(
      startCodexChatGPTLocalProxy({ ...base, expiresAt: FUTURE, token: ' ' }, { now: () => NOW }),
    ).rejects.toThrow(/Codex credential .* malformed/);
    await expect(
      startCodexChatGPTLocalProxy({ ...base, expiresAt: PAST, token: 'tok' }, { now: () => NOW }),
    ).rejects.toThrow(/expired/);
    await expect(
      startCodexChatGPTLocalProxy(
        { ...base, accountId: '', expiresAt: FUTURE, token: 'tok' },
        { now: () => NOW },
      ),
    ).rejects.toThrow(/malformed/);
  });

  it('forwards Responses calls to ChatGPT with the real token and account id only', async () => {
    const seen: Seen[] = [];
    const proxy = await startCodexChatGPTLocalProxy(
      {
        accountId: 'acct_1',
        expiresAt: FUTURE,
        token: 'chatgpt-access-secret',
        type: 'codex-chatgpt-local-proxy',
      },
      { fetch: recordingFetch(seen), now: () => NOW },
    );

    const res = await fetch(`${proxy.baseUrl}/responses`, {
      body: '{"model":"gpt-5-codex"}',
      headers: {
        'authorization': `Bearer ${proxy.runToken}`,
        'content-type': 'application/json',
        'originator': 'codex_cli_rs',
        'x-forwarded-for': '10.0.0.1',
      },
      method: 'POST',
    });

    expect(res.status).toBe(200);
    expect(proxy.runToken).not.toContain('chatgpt-access-secret');
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe(`${DEFAULT_CODEX_CHATGPT_UPSTREAM}/responses`);
    expect(seen[0].method).toBe('POST');
    expect(seen[0].body).toBe('{"model":"gpt-5-codex"}');
    expect(seen[0].headers.get('authorization')).toBe('Bearer chatgpt-access-secret');
    expect(seen[0].headers.get('chatgpt-account-id')).toBe('acct_1');
    expect(seen[0].headers.get('originator')).toBe('codex_cli_rs');
    expect(seen[0].headers.get('x-forwarded-for')).toBeNull();
  });

  it('serves the model list without a body and refuses other paths, methods and tokens', async () => {
    const seen: Seen[] = [];
    const proxy = await startCodexChatGPTLocalProxy(
      {
        accountId: 'acct_1',
        expiresAt: FUTURE,
        token: 'secret',
        type: 'codex-chatgpt-local-proxy',
      },
      { fetch: recordingFetch(seen), now: () => NOW },
    );
    const auth = { authorization: `Bearer ${proxy.runToken}` };

    expect(
      (await fetch(`${proxy.baseUrl}/models?client_version=1`, { headers: auth })).status,
    ).toBe(200);
    expect(seen[0].url).toBe(`${DEFAULT_CODEX_CHATGPT_UPSTREAM}/models?client_version=1`);
    expect(seen[0].body).toBe('');

    const missing = await fetch(`${proxy.baseUrl}/wham/usage`, { headers: auth });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: { message: 'Not found' } });
    expect((await fetch(`${proxy.baseUrl}/responses`, { headers: auth })).status).toBe(405);
    const wrong = await fetch(`${proxy.baseUrl}/responses`, {
      body: '{}',
      headers: { authorization: 'Bearer nope' },
      method: 'POST',
    });
    expect(wrong.status).toBe(401);
    expect(seen).toHaveLength(1);
  });

  it('stops working once closed', async () => {
    const seen: Seen[] = [];
    const proxy = await startCodexChatGPTLocalProxy(
      { accountId: 'a', expiresAt: FUTURE, token: 'secret', type: 'codex-chatgpt-local-proxy' },
      { fetch: recordingFetch(seen), now: () => NOW },
    );
    const { baseUrl, runToken } = proxy;
    await proxy.close();
    await expect(
      fetch(`${baseUrl}/responses`, {
        body: '{}',
        headers: { authorization: `Bearer ${runToken}` },
        method: 'POST',
      }),
    ).rejects.toThrow();
    expect(seen).toHaveLength(0);
  });
});

describe('Antigravity Cloud Code local proxy', () => {
  afterEach(async () => {
    await closeAllLocalCredentialProxies();
  });

  it('refuses malformed or expired credentials', async () => {
    await expect(
      startAntigravityOAuthLocalProxy(
        { expiresAt: 'soon', token: 'tok', type: 'antigravity-oauth-local-proxy' },
        { now: () => NOW },
      ),
    ).rejects.toThrow(/Antigravity credential .* malformed/);
    await expect(
      startAntigravityOAuthLocalProxy(
        { expiresAt: PAST, token: 'tok', type: 'antigravity-oauth-local-proxy' },
        { now: () => NOW },
      ),
    ).rejects.toThrow(/expired/);
  });

  it('forwards Cloud Code RPCs with the real Google token in place of the placeholder', async () => {
    const seen: Seen[] = [];
    const proxy = await startAntigravityOAuthLocalProxy(
      { expiresAt: FUTURE, token: 'ya29.google-secret', type: 'antigravity-oauth-local-proxy' },
      { fetch: recordingFetch(seen), now: () => NOW },
    );

    const res = await fetch(`${proxy.baseUrl}/v1internal:streamGenerateContent?alt=sse`, {
      body: '{"request":{}}',
      headers: {
        'authorization': `Bearer ${proxy.runToken}`,
        'user-agent': 'antigravity/cli/1.6.5',
        'x-goog-api-key': 'should-not-pass',
      },
      method: 'POST',
    });

    expect(res.status).toBe(200);
    expect(seen[0].url).toBe(
      `${DEFAULT_ANTIGRAVITY_CLOUD_CODE_UPSTREAM}/v1internal:streamGenerateContent?alt=sse`,
    );
    expect(seen[0].headers.get('authorization')).toBe('Bearer ya29.google-secret');
    expect(seen[0].headers.get('user-agent')).toBe('antigravity/cli/1.6.5');
    expect(seen[0].headers.get('x-goog-api-key')).toBeNull();
    expect(seen[0].body).toBe('{"request":{}}');
  });

  it('answers refusals in Google error shape and never forwards other paths', async () => {
    const seen: Seen[] = [];
    const proxy = await startAntigravityOAuthLocalProxy(
      { expiresAt: FUTURE, token: 'secret', type: 'antigravity-oauth-local-proxy' },
      { fetch: recordingFetch(seen), now: () => NOW },
    );

    const missing = await fetch(`${proxy.baseUrl}/oauth2/v2/userinfo`, {
      headers: { authorization: `Bearer ${proxy.runToken}` },
    });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({
      error: { code: 404, message: 'Not found', status: 'NOT_FOUND' },
    });

    const unauth = await fetch(`${proxy.baseUrl}/v1internal:loadCodeAssist`, {
      body: '{}',
      headers: { authorization: 'Bearer ya29.someone-else' },
      method: 'POST',
    });
    expect(unauth.status).toBe(401);
    expect(await unauth.json()).toMatchObject({ error: { status: 'UNAUTHENTICATED' } });
    expect(seen).toHaveLength(0);
  });
});
