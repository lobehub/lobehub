import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ANTHROPIC_OAUTH_BETA,
  closeAllLocalCredentialProxies,
  createAccountConcurrencyGate,
  isValidLocalProxyUpstreamBaseUrl,
  type LocalProxyRateLimitEvent,
  parseUnifiedRateLimitHeaders,
  resetLocalProxyTelemetryState,
  startClaudeOAuthLocalProxy,
} from './localCredentialProxy';

const FUTURE = '2027-01-01T00:00:00.000Z';
const NOW = Date.parse('2026-12-28T00:00:00.000Z');
const PAST = '2026-12-01T00:00:00.000Z';

describe('localCredentialProxy', () => {
  afterEach(async () => {
    await closeAllLocalCredentialProxies();
    resetLocalProxyTelemetryState();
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

  describe('per-account concurrency gate', () => {
    it('shares a concurrency cap across parallel proxy instances for the same account and queues the 3rd request until a stream finishes', async () => {
      const gate = createAccountConcurrencyGate();
      let activeUpstream = 0;
      let peakUpstream = 0;
      const streamControllers: Array<ReadableStreamDefaultController<Uint8Array>> = [];

      const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith('/count_tokens')) {
          return new Response('{"input_tokens":5}', {
            headers: { 'content-type': 'application/json' },
            status: 200,
          });
        }
        activeUpstream += 1;
        peakUpstream = Math.max(peakUpstream, activeUpstream);
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            streamControllers.push(controller);
            controller.enqueue(new TextEncoder().encode('data: start\n\n'));
          },
        });
        return new Response(body, {
          headers: { 'content-type': 'text/event-stream' },
          status: 200,
        });
      });

      const secret = {
        accountKey: 'purchase-shared-1',
        expiresAt: FUTURE,
        maxConcurrency: 2,
        token: 'sk-ant-oat-shared',
        type: 'claude-oauth-local-proxy' as const,
      };

      const proxyA = await startClaudeOAuthLocalProxy(secret, {
        concurrencyGate: gate,
        fetch: mockFetch as typeof fetch,
        now: () => NOW,
      });
      const proxyB = await startClaudeOAuthLocalProxy(secret, {
        concurrencyGate: gate,
        fetch: mockFetch as typeof fetch,
        now: () => NOW,
      });

      const send = (p: typeof proxyA) =>
        fetch(`${p.baseUrl}/v1/messages`, {
          body: '{"stream":true}',
          headers: { authorization: `Bearer ${p.runToken}` },
          method: 'POST',
        }).then((r) => r.text());

      // Start 3 concurrent requests across two separate Brain runs sharing `accountKey`.
      const r1 = send(proxyA);
      const r2 = send(proxyB);
      const r3 = send(proxyA);

      // Wait until the first two streams enter upstream; the 3rd must stay queued.
      await vi.waitFor(() => {
        expect(streamControllers).toHaveLength(2);
        expect(gate.inFlight('purchase-shared-1')).toBe(2);
        expect(gate.queued('purchase-shared-1')).toBe(1);
      });
      expect(peakUpstream).toBe(2);

      // Lightweight count_tokens is not blocked by full `/v1/messages` slots.
      const countRes = await fetch(`${proxyA.baseUrl}/v1/messages/count_tokens`, {
        body: '{}',
        headers: { authorization: `Bearer ${proxyA.runToken}` },
        method: 'POST',
      });
      expect(countRes.status).toBe(200);

      // Close stream 1 -> slot transfers to queued request 3.
      activeUpstream -= 1;
      streamControllers[0]!.enqueue(new TextEncoder().encode('data: done-1\n\n'));
      streamControllers[0]!.close();
      expect(await r1).toContain('done-1');

      await vi.waitFor(() => {
        expect(streamControllers).toHaveLength(3);
      });
      expect(peakUpstream).toBe(2);

      // Finish remaining streams cleanly.
      activeUpstream -= 1;
      streamControllers[1]!.close();
      activeUpstream -= 1;
      streamControllers[2]!.enqueue(new TextEncoder().encode('data: done-3\n\n'));
      streamControllers[2]!.close();

      await r2;
      expect(await r3).toContain('done-3');
      expect(gate.inFlight('purchase-shared-1')).toBe(0);
      expect(gate.queued('purchase-shared-1')).toBe(0);
    });

    it('returns 429 rate_limit_error on queue overflow or queue timeout and cleans up aborted waiters', async () => {
      const gate = createAccountConcurrencyGate();
      const controllers: Array<ReadableStreamDefaultController<Uint8Array>> = [];
      const mockFetch = vi.fn(
        async () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controllers.push(controller);
              },
            }),
            { status: 200 },
          ),
      );

      const proxy = await startClaudeOAuthLocalProxy(
        {
          accountKey: 'purchase-overflow',
          expiresAt: FUTURE,
          maxConcurrency: 1,
          token: 'sk-ant-oat-overflow',
          type: 'claude-oauth-local-proxy',
        },
        {
          concurrencyGate: gate,
          fetch: mockFetch as typeof fetch,
          maxQueued: 1,
          now: () => NOW,
          queueTimeoutMs: 80,
        },
      );

      const p1 = fetch(`${proxy.baseUrl}/v1/messages`, {
        body: '{}',
        headers: { authorization: `Bearer ${proxy.runToken}` },
        method: 'POST',
      }).then((r) => r.text());

      await vi.waitFor(() => expect(gate.inFlight('purchase-overflow')).toBe(1));

      // 2nd request occupies the single queue slot and times out after 80ms -> 429.
      const p2 = fetch(`${proxy.baseUrl}/v1/messages`, {
        body: '{}',
        headers: { authorization: `Bearer ${proxy.runToken}` },
        method: 'POST',
      });
      await vi.waitFor(() => expect(gate.queued('purchase-overflow')).toBe(1));

      // 3rd request immediately overflows `maxQueued: 1` -> 429 with Retry-After.
      const res3 = await fetch(`${proxy.baseUrl}/v1/messages`, {
        body: '{}',
        headers: { authorization: `Bearer ${proxy.runToken}` },
        method: 'POST',
      });
      expect(res3.status).toBe(429);
      expect(res3.headers.get('retry-after')).toBe('5');
      expect(await res3.json()).toMatchObject({
        error: { type: 'rate_limit_error' },
        type: 'error',
      });

      const res2 = await p2;
      expect(res2.status).toBe(429);

      controllers[0]!.close();
      await p1;
      expect(gate.inFlight('purchase-overflow')).toBe(0);
      expect(gate.queued('purchase-overflow')).toBe(0);
    });
  });

  describe('rate-limit header parsing and throttled telemetry reporting', () => {
    it('parses unified 5h/7d headers, clamps utilization, and normalizes Unix/ISO reset times', () => {
      const parsed = parseUnifiedRateLimitHeaders(
        new Headers({
          'anthropic-ratelimit-unified-5h-reset': '1766329200',
          'anthropic-ratelimit-unified-5h-utilization': '0.42',
          'anthropic-ratelimit-unified-7d-reset': '2026-12-28T12:00:00.000Z',
          'anthropic-ratelimit-unified-7d-utilization': '1.5',
          'anthropic-ratelimit-unified-status': 'allowed_warning',
        }),
      );
      expect(parsed).toEqual({
        fiveHour: { resetsAt: new Date(1766329200 * 1000).toISOString(), utilization: 0.42 },
        sevenDay: { resetsAt: '2026-12-28T12:00:00.000Z', utilization: 1 },
        status: 'allowed_warning',
      });
      expect(parseUnifiedRateLimitHeaders(new Headers())).toBeUndefined();
    });

    it('reports unified rate-limit headers asynchronously with run JWT, throttles normal reports, and bypasses throttle on 401/rejected', async () => {
      let clock = NOW;
      const reportedPosts: Array<{ auth: string | null; body: unknown; url: string }> = [];
      const events: LocalProxyRateLimitEvent[] = [];
      let nextUpstreamStatus = 200;
      let nextStatusHeader = 'allowed';

      const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/agent/cc-bundle-relay/usage')) {
          reportedPosts.push({
            auth: new Headers(init?.headers).get('authorization'),
            body: JSON.parse(String(init?.body ?? '{}')),
            url,
          });
          return new Response(JSON.stringify({ result: 'recorded' }), { status: 200 });
        }
        const headers: Record<string, string> = { 'content-type': 'application/json' };
        if (nextUpstreamStatus !== 401) {
          headers['anthropic-ratelimit-unified-5h-utilization'] = '0.61';
          headers['anthropic-ratelimit-unified-status'] = nextStatusHeader;
        }
        return new Response('{"ok":true}', { headers, status: nextUpstreamStatus });
      });

      const proxy = await startClaudeOAuthLocalProxy(
        {
          accountKey: 'purchase-telemetry-1',
          expiresAt: FUTURE,
          reportRateLimit: true,
          token: 'sk-ant-oat-telemetry',
          type: 'claude-oauth-local-proxy',
        },
        {
          fetch: mockFetch as typeof fetch,
          now: () => clock,
          onRateLimitReport: (ev) => {
            events.push(ev);
          },
          rateLimitReportIntervalMs: 60_000,
          reportAuthToken: 'hetero-op-jwt-123',
          reportServerUrl: 'https://api.lobehub.com',
        },
      );

      // 1st request -> reports immediately.
      await fetch(`${proxy.baseUrl}/v1/messages`, {
        body: '{}',
        headers: { authorization: `Bearer ${proxy.runToken}` },
        method: 'POST',
      });
      await vi.waitFor(() => expect(reportedPosts).toHaveLength(1));
      expect(reportedPosts[0]).toEqual({
        auth: 'Bearer hetero-op-jwt-123',
        body: {
          fiveHour: { resetsAt: null, utilization: 0.61 },
          sevenDay: null,
          status: 'allowed',
        },
        url: 'https://api.lobehub.com/api/agent/cc-bundle-relay/usage',
      });

      // 2nd normal request 10s later -> throttled.
      clock += 10_000;
      await fetch(`${proxy.baseUrl}/v1/messages`, {
        body: '{}',
        headers: { authorization: `Bearer ${proxy.runToken}` },
        method: 'POST',
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(reportedPosts).toHaveLength(1);

      // Urgent `status: 'rejected'` also bypasses the normal 60s throttle.
      nextUpstreamStatus = 429;
      nextStatusHeader = 'rejected';
      const rejectedRes = await fetch(`${proxy.baseUrl}/v1/messages`, {
        body: '{}',
        headers: { authorization: `Bearer ${proxy.runToken}` },
        method: 'POST',
      });
      expect(rejectedRes.status).toBe(429);
      await vi.waitFor(() => expect(reportedPosts).toHaveLength(2));
      expect(reportedPosts[1]?.body).toEqual({
        fiveHour: { resetsAt: null, utilization: 0.61 },
        sevenDay: null,
        status: 'rejected',
      });

      // Advance past urgent throttle floor (10s) -> upstream 401 reports upstreamStatus: 401.
      clock += 10_000;
      nextUpstreamStatus = 401;
      const unauthRes = await fetch(`${proxy.baseUrl}/v1/messages`, {
        body: '{}',
        headers: { authorization: `Bearer ${proxy.runToken}` },
        method: 'POST',
      });
      expect(unauthRes.status).toBe(401);
      await vi.waitFor(() => expect(reportedPosts).toHaveLength(3));
      expect(reportedPosts[2]?.body).toEqual({ upstreamStatus: 401 });
      expect(events).toHaveLength(3);
    });

    it('defaults normal rate-limit reporting throttle to 15 seconds', async () => {
      let clock = NOW;
      const reportedPosts: Array<{ body: unknown }> = [];

      const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/agent/cc-bundle-relay/usage')) {
          reportedPosts.push({ body: JSON.parse(String(init?.body ?? '{}')) });
          return new Response(JSON.stringify({ result: 'recorded' }), { status: 200 });
        }
        return new Response('{"ok":true}', {
          headers: {
            'anthropic-ratelimit-unified-5h-utilization': '0.35',
            'anthropic-ratelimit-unified-status': 'allowed',
            'content-type': 'application/json',
          },
          status: 200,
        });
      });

      const proxy = await startClaudeOAuthLocalProxy(
        {
          accountKey: 'purchase-telemetry-default-interval',
          expiresAt: FUTURE,
          reportRateLimit: true,
          token: 'sk-ant-oat-telemetry-default',
          type: 'claude-oauth-local-proxy',
        },
        {
          fetch: mockFetch as typeof fetch,
          now: () => clock,
          reportAuthToken: 'hetero-op-jwt-default',
          reportServerUrl: 'https://api.lobehub.com',
        },
      );

      await fetch(`${proxy.baseUrl}/v1/messages`, {
        body: '{}',
        headers: { authorization: `Bearer ${proxy.runToken}` },
        method: 'POST',
      });
      await vi.waitFor(() => expect(reportedPosts).toHaveLength(1));

      // Still throttled at 14s.
      clock += 14_000;
      await fetch(`${proxy.baseUrl}/v1/messages`, {
        body: '{}',
        headers: { authorization: `Bearer ${proxy.runToken}` },
        method: 'POST',
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(reportedPosts).toHaveLength(1);

      // Allowed again once 15s has elapsed.
      clock += 1_000;
      await fetch(`${proxy.baseUrl}/v1/messages`, {
        body: '{}',
        headers: { authorization: `Bearer ${proxy.runToken}` },
        method: 'POST',
      });
      await vi.waitFor(() => expect(reportedPosts).toHaveLength(2));
    });
  });
});
