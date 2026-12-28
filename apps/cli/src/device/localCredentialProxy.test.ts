import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ANTHROPIC_OAUTH_BETA,
  closeAllLocalCredentialProxies,
  isValidLocalProxyUpstreamBaseUrl,
  startClaudeOAuthLocalProxy,
} from './localCredentialProxy';

const FUTURE = '2027-01-01T00:00:00.000Z';
const NOW = Date.parse('2026-12-28T00:00:00.000Z');
const PAST = '2026-12-01T00:00:00.000Z';

describe('localCredentialProxy', () => {
  afterEach(async () => {
    await closeAllLocalCredentialProxies();
    vi.restoreAllMocks();
  });

  describe('isValidLocalProxyUpstreamBaseUrl', () => {
    it('accepts https URLs and loopback http URLs without credentials or query strings', () => {
      expect(isValidLocalProxyUpstreamBaseUrl('https://api.anthropic.com')).toBe(true);
      expect(isValidLocalProxyUpstreamBaseUrl('http://127.0.0.1:4000')).toBe(true);
      expect(isValidLocalProxyUpstreamBaseUrl('http://localhost:4000')).toBe(true);
    });

    it('rejects non-loopback http URLs, embedded credentials, query strings, and hashes', () => {
      expect(isValidLocalProxyUpstreamBaseUrl('http://169.254.169.254')).toBe(false);
      expect(isValidLocalProxyUpstreamBaseUrl('https://user:pass@api.anthropic.com')).toBe(false);
      expect(isValidLocalProxyUpstreamBaseUrl('https://api.anthropic.com?foo=bar')).toBe(false);
      expect(isValidLocalProxyUpstreamBaseUrl('https://api.anthropic.com#frag')).toBe(false);
      expect(isValidLocalProxyUpstreamBaseUrl('not-a-url')).toBe(false);
    });
  });

  it('rejects malformed or expired credentials before binding a port', async () => {
    await expect(
      startClaudeOAuthLocalProxy(
        { expiresAt: FUTURE, token: '   ', type: 'claude-oauth-local-proxy' },
        { now: () => NOW },
      ),
    ).rejects.toThrow(/malformed/i);

    await expect(
      startClaudeOAuthLocalProxy(
        { expiresAt: PAST, token: 'sk-ant-oat-secret', type: 'claude-oauth-local-proxy' },
        { now: () => NOW },
      ),
    ).rejects.toThrow(/expired/i);

    await expect(
      startClaudeOAuthLocalProxy(
        {
          expiresAt: FUTURE,
          token: 'sk-ant-oat-secret',
          type: 'claude-oauth-local-proxy',
          upstreamBaseUrl: 'http://169.254.169.254',
        },
        { now: () => NOW },
      ),
    ).rejects.toThrow(/invalid upstream URL/i);
  });

  it('injects the real OAuth token and beta flag upstream while never exposing it to the client', async () => {
    let seenUrl = '';
    let seenHeaders: Headers | undefined;
    let seenBody = '';
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenHeaders = new Headers(init?.headers);
      const chunks: Uint8Array[] = [];
      if (init?.body && typeof (init.body as ReadableStream).getReader === 'function') {
        const reader = (init.body as ReadableStream<Uint8Array>).getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) chunks.push(value);
        }
      }
      seenBody = Buffer.concat(chunks).toString('utf8');
      return new Response(JSON.stringify({ id: 'msg_1', type: 'message' }), {
        headers: {
          'anthropic-ratelimit-unified-5h-utilization': '0.12',
          'content-type': 'application/json',
        },
        status: 200,
      });
    });

    const proxy = await startClaudeOAuthLocalProxy(
      {
        expiresAt: FUTURE,
        token: 'sk-ant-oat-real-secret',
        type: 'claude-oauth-local-proxy',
        upstreamBaseUrl: 'https://api.anthropic.test',
      },
      { fetch: mockFetch as typeof fetch, now: () => NOW },
    );

    expect(proxy.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(proxy.runToken).not.toContain('sk-ant-oat-real-secret');

    const res = await fetch(`${proxy.baseUrl}/v1/messages?beta=true`, {
      body: JSON.stringify({ max_tokens: 64, messages: [], model: 'claude-sonnet-4-6' }),
      headers: {
        'anthropic-beta': 'interleaved-thinking-2025-05-14',
        'anthropic-version': '2023-06-01',
        'authorization': `Bearer ${proxy.runToken}`,
        'content-type': 'application/json',
        'x-forwarded-for': '1.2.3.4',
      },
      method: 'POST',
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('anthropic-ratelimit-unified-5h-utilization')).toBe('0.12');
    expect(await res.json()).toEqual({ id: 'msg_1', type: 'message' });

    expect(seenUrl).toBe('https://api.anthropic.test/v1/messages?beta=true');
    expect(seenHeaders?.get('authorization')).toBe('Bearer sk-ant-oat-real-secret');
    expect(seenHeaders?.get('anthropic-beta')).toBe(
      `interleaved-thinking-2025-05-14,${ANTHROPIC_OAUTH_BETA}`,
    );
    expect(seenHeaders?.get('anthropic-version')).toBe('2023-06-01');
    expect(seenHeaders?.get('x-forwarded-for')).toBeNull();
    expect(JSON.parse(seenBody)).toEqual({
      max_tokens: 64,
      messages: [],
      model: 'claude-sonnet-4-6',
    });
  });

  it('streams SSE responses incrementally without buffering', async () => {
    const encoder = new TextEncoder();
    const mockFetch = vi.fn(async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('event: message_start\ndata: {"id":"1"}\n\n'));
          controller.enqueue(encoder.encode('event: message_stop\ndata: {}\n\n'));
          controller.close();
        },
      });
      return new Response(stream, {
        headers: { 'content-type': 'text/event-stream' },
        status: 200,
      });
    });

    const proxy = await startClaudeOAuthLocalProxy(
      { expiresAt: FUTURE, token: 'sk-ant-oat-stream', type: 'claude-oauth-local-proxy' },
      { fetch: mockFetch as typeof fetch, now: () => NOW },
    );

    const res = await fetch(`${proxy.baseUrl}/v1/messages`, {
      body: '{}',
      headers: {
        'authorization': `Bearer ${proxy.runToken}`,
        'content-type': 'application/json',
      },
      method: 'POST',
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect(await res.text()).toBe(
      'event: message_start\ndata: {"id":"1"}\n\nevent: message_stop\ndata: {}\n\n',
    );
  });

  it('enforces path allowlist, method, bearer token, mixed x-api-key, and runtime expiry', async () => {
    let clock = NOW;
    const mockFetch = vi.fn(async () => new Response('{"input_tokens":5}', { status: 200 }));

    const proxy = await startClaudeOAuthLocalProxy(
      {
        expiresAt: new Date(NOW + 60_000).toISOString(),
        token: 'sk-ant-oat-guard',
        type: 'claude-oauth-local-proxy',
      },
      { fetch: mockFetch as typeof fetch, now: () => clock },
    );

    // Disallowed path -> 404
    const notFound = await fetch(`${proxy.baseUrl}/v1/models`, {
      headers: { authorization: `Bearer ${proxy.runToken}` },
      method: 'POST',
    });
    expect(notFound.status).toBe(404);

    // Disallowed method -> 405
    const wrongMethod = await fetch(`${proxy.baseUrl}/v1/messages`, {
      headers: { authorization: `Bearer ${proxy.runToken}` },
      method: 'GET',
    });
    expect(wrongMethod.status).toBe(405);

    // Wrong bearer token -> 401
    const wrongToken = await fetch(`${proxy.baseUrl}/v1/messages`, {
      body: '{}',
      headers: { authorization: 'Bearer wrong-token' },
      method: 'POST',
    });
    expect(wrongToken.status).toBe(401);

    // Mixed x-api-key header -> 401
    const mixedAuth = await fetch(`${proxy.baseUrl}/v1/messages`, {
      body: '{}',
      headers: {
        'authorization': `Bearer ${proxy.runToken}`,
        'x-api-key': 'sk-other',
      },
      method: 'POST',
    });
    expect(mixedAuth.status).toBe(401);

    // Allowed count_tokens path -> 200
    const countRes = await fetch(`${proxy.baseUrl}/v1/messages/count_tokens`, {
      body: '{}',
      headers: { authorization: `Bearer ${proxy.runToken}` },
      method: 'POST',
    });
    expect(countRes.status).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // Expired mid-run -> 401 without calling upstream
    clock = NOW + 60_000;
    const expiredRes = await fetch(`${proxy.baseUrl}/v1/messages`, {
      body: '{}',
      headers: { authorization: `Bearer ${proxy.runToken}` },
      method: 'POST',
    });
    expect(expiredRes.status).toBe(401);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // After close, connection is refused
    await proxy.close();
    await expect(
      fetch(`${proxy.baseUrl}/v1/messages`, {
        body: '{}',
        headers: { authorization: `Bearer ${proxy.runToken}` },
        method: 'POST',
      }),
    ).rejects.toThrow();
  });

  it('never leaks the OAuth token when upstream fails', async () => {
    const mockFetch = vi.fn(async () => {
      throw new Error('connect ECONNREFUSED sk-ant-oat-secret-leak');
    });

    const proxy = await startClaudeOAuthLocalProxy(
      { expiresAt: FUTURE, token: 'sk-ant-oat-secret-leak', type: 'claude-oauth-local-proxy' },
      { fetch: mockFetch as typeof fetch, now: () => NOW },
    );

    const res = await fetch(`${proxy.baseUrl}/v1/messages`, {
      body: '{}',
      headers: { authorization: `Bearer ${proxy.runToken}` },
      method: 'POST',
    });
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(text).not.toContain('sk-ant-oat-secret-leak');
  });
});
