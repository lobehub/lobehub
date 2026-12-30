import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  closeAllLocalCredentialProxies,
  DEFAULT_ANTIGRAVITY_CLOUD_CODE_UPSTREAM,
  LocalProxyRenewalFatalError,
  MANAGED_RENEW_RUN_CREDENTIAL_PATH,
  startAntigravityOAuthLocalProxy,
} from './localCredentialProxy';

const T0 = Date.parse('2026-06-01T00:00:00.000Z');
const ONE_HOUR = 60 * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();

describe('Antigravity local proxy mid-run token renewal', () => {
  afterEach(async () => {
    await closeAllLocalCredentialProxies();
  });

  it('renews in the background within the proactive window without blocking the first request', async () => {
    let clock = T0;
    const seenTokens: string[] = [];
    let releaseRenewal!: () => void;
    const renewToken = vi.fn(
      () =>
        new Promise<{ expiresAt: string; token: string }>((resolve) => {
          releaseRenewal = () =>
            resolve({
              expiresAt: iso(clock + ONE_HOUR),
              token: 'ya29.fresh-1',
            });
        }),
    );

    const proxy = await startAntigravityOAuthLocalProxy(
      {
        expiresAt: iso(T0 + ONE_HOUR),
        token: 'ya29.initial',
        type: 'antigravity-oauth-local-proxy',
      },
      {
        fetch: async (_input, init) => {
          seenTokens.push(new Headers(init?.headers).get('authorization') ?? '');
          return new Response('{}', {
            headers: { 'content-type': 'application/json' },
            status: 200,
          });
        },
        now: () => clock,
        renewToken,
      },
    );
    expect(proxy.renewable).toBe(true);

    // 5 minutes left: inside proactive window (10m) but outside blocking window (2m).
    // r1 must finish immediately with the still-valid token even while renewal is pending.
    clock = T0 + 55 * 60 * 1000;
    const r1 = await fetch(`${proxy.baseUrl}/v1internal:generateContent`, {
      body: '{"a":1}',
      headers: { authorization: `Bearer ${proxy.runToken}` },
      method: 'POST',
    });
    expect(r1.status).toBe(200);
    expect(renewToken).toHaveBeenCalledTimes(1);
    expect(renewToken).toHaveBeenCalledWith(
      expect.objectContaining({
        forceRefresh: false,
        previousExpiresAt: iso(T0 + ONE_HOUR),
      }),
    );

    releaseRenewal();
    await new Promise((resolve) => setTimeout(resolve, 10));

    const r2 = await fetch(`${proxy.baseUrl}/v1internal:generateContent`, {
      body: '{"a":2}',
      headers: { authorization: `Bearer ${proxy.runToken}` },
      method: 'POST',
    });
    expect(r2.status).toBe(200);
    expect(seenTokens).toEqual(['Bearer ya29.initial', 'Bearer ya29.fresh-1']);
    expect(renewToken).toHaveBeenCalledTimes(1);
  });

  it('blocks and renews before sending when near or past expiry, coalescing concurrent requests', async () => {
    let clock = T0;
    const seenTokens: string[] = [];
    let releaseRenewal!: () => void;
    const renewToken = vi.fn(
      () =>
        new Promise<{ expiresAt: string; token: string }>((resolve) => {
          releaseRenewal = () =>
            resolve({ expiresAt: iso(clock + ONE_HOUR), token: 'ya29.after-2h' });
        }),
    );

    const proxy = await startAntigravityOAuthLocalProxy(
      {
        expiresAt: iso(T0 + ONE_HOUR),
        token: 'ya29.initial',
        type: 'antigravity-oauth-local-proxy',
      },
      {
        fetch: async (_input, init) => {
          seenTokens.push(new Headers(init?.headers).get('authorization') ?? '');
          return new Response('{}', {
            headers: { 'content-type': 'application/json' },
            status: 200,
          });
        },
        now: () => clock,
        renewToken,
      },
    );

    // Jump 2 hours ahead (e.g. after a long idle shell command): token is well past expiry.
    clock = T0 + 2 * ONE_HOUR;
    const p1 = fetch(`${proxy.baseUrl}/v1internal:generateContent`, {
      body: '{"n":1}',
      headers: { authorization: `Bearer ${proxy.runToken}` },
      method: 'POST',
    });
    const p2 = fetch(`${proxy.baseUrl}/v1internal:generateContent`, {
      body: '{"n":2}',
      headers: { authorization: `Bearer ${proxy.runToken}` },
      method: 'POST',
    });

    await vi.waitFor(() => expect(renewToken).toHaveBeenCalledTimes(1));
    releaseRenewal();

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(renewToken).toHaveBeenCalledTimes(1);
    expect(seenTokens).toEqual(['Bearer ya29.after-2h', 'Bearer ya29.after-2h']);
  });

  it('refreshes reactively on upstream 401 and transparently replays the POST body once', async () => {
    const clock = T0;
    const seen: { auth: string | null; body: string }[] = [];
    const renewToken = vi.fn(async () => ({
      expiresAt: iso(clock + ONE_HOUR),
      token: 'ya29.recovered',
    }));

    const proxy = await startAntigravityOAuthLocalProxy(
      { expiresAt: iso(T0 + ONE_HOUR), token: 'ya29.stale', type: 'antigravity-oauth-local-proxy' },
      {
        fetch: async (_input, init) => {
          const auth = new Headers(init?.headers).get('authorization');
          const body = init?.body ? await new Response(init.body).text() : '';
          seen.push({ auth, body });
          if (auth === 'Bearer ya29.stale') {
            return new Response('{"error":{"code":401}}', {
              headers: { 'content-type': 'application/json' },
              status: 401,
            });
          }
          return new Response('{"ok":true}', {
            headers: { 'content-type': 'application/json' },
            status: 200,
          });
        },
        now: () => clock,
        renewToken,
      },
    );

    const payload = JSON.stringify({ contents: [{ parts: [{ text: 'hello' }] }] });
    const res = await fetch(`${proxy.baseUrl}/v1internal:streamGenerateContent?alt=sse`, {
      body: payload,
      headers: { authorization: `Bearer ${proxy.runToken}` },
      method: 'POST',
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(renewToken).toHaveBeenCalledTimes(1);
    expect(renewToken).toHaveBeenCalledWith(expect.objectContaining({ forceRefresh: true }));
    expect(seen).toEqual([
      { auth: 'Bearer ya29.stale', body: payload },
      { auth: 'Bearer ya29.recovered', body: payload },
    ]);
  });

  it('replays a staggered concurrent 401 using the already-renewed token without hitting cooldown', async () => {
    const clock = T0;
    const seen: { auth: string | null; body: string }[] = [];
    let staleArrivals = 0;
    let releaseFirst401!: () => void;
    const first401Ready = new Promise<void>((resolve) => {
      releaseFirst401 = resolve;
    });
    let releaseSecond401!: () => void;
    const second401Ready = new Promise<void>((resolve) => {
      releaseSecond401 = resolve;
    });
    const renewToken = vi.fn(async () => ({
      expiresAt: iso(clock + ONE_HOUR),
      token: 'ya29.recovered',
    }));

    const proxy = await startAntigravityOAuthLocalProxy(
      { expiresAt: iso(T0 + ONE_HOUR), token: 'ya29.stale', type: 'antigravity-oauth-local-proxy' },
      {
        fetch: async (_input, init) => {
          const auth = new Headers(init?.headers).get('authorization');
          const body = init?.body ? await new Response(init.body).text() : '';
          seen.push({ auth, body });
          if (auth === 'Bearer ya29.stale') {
            const reqId = JSON.parse(body).req as number;
            staleArrivals += 1;
            if (staleArrivals === 2) releaseFirst401();
            await (reqId === 1 ? first401Ready : second401Ready);
            return new Response('{"error":{"code":401}}', {
              headers: { 'content-type': 'application/json' },
              status: 401,
            });
          }
          return new Response(JSON.stringify({ ok: true, req: JSON.parse(body).req }), {
            headers: { 'content-type': 'application/json' },
            status: 200,
          });
        },
        now: () => clock,
        renewToken,
      },
    );

    const p1 = fetch(`${proxy.baseUrl}/v1internal:generateContent`, {
      body: '{"req":1}',
      headers: { authorization: `Bearer ${proxy.runToken}` },
      method: 'POST',
    });
    const p2 = fetch(`${proxy.baseUrl}/v1internal:generateContent`, {
      body: '{"req":2}',
      headers: { authorization: `Bearer ${proxy.runToken}` },
      method: 'POST',
    });

    // Both requests enter upstream with the stale token; the first 401 finishes renewing and replaying.
    const r1 = await p1;
    expect(r1.status).toBe(200);
    expect(await r1.json()).toEqual({ ok: true, req: 1 });
    expect(renewToken).toHaveBeenCalledTimes(1);

    // Deliver the second staggered 401 after inFlightRenewal has cleared and within cooldown.
    releaseSecond401();
    const r2 = await p2;
    expect(r2.status).toBe(200);
    expect(await r2.json()).toEqual({ ok: true, req: 2 });
    expect(renewToken).toHaveBeenCalledTimes(1);
    expect(seen.filter((s) => s.auth === 'Bearer ya29.stale')).toHaveLength(2);
    expect(seen.filter((s) => s.auth === 'Bearer ya29.recovered')).toHaveLength(2);
  });

  it('streams oversized POST bodies without full buffering and still refreshes for the next request on 401', async () => {
    const seen: { auth: string | null; bodyLength: number }[] = [];
    const renewToken = vi.fn(async () => ({
      expiresAt: iso(T0 + 2 * ONE_HOUR),
      token: 'ya29.next',
    }));

    const proxy = await startAntigravityOAuthLocalProxy(
      { expiresAt: iso(T0 + ONE_HOUR), token: 'ya29.old', type: 'antigravity-oauth-local-proxy' },
      {
        fetch: async (_input, init) => {
          const auth = new Headers(init?.headers).get('authorization');
          const body = init?.body ? await new Response(init.body).text() : '';
          seen.push({ auth, bodyLength: body.length });
          return new Response('{}', {
            headers: { 'content-type': 'application/json' },
            status: auth === 'Bearer ya29.old' ? 401 : 200,
          });
        },
        maxReplayableBodyBytes: 64,
        now: () => T0,
        renewToken,
      },
    );

    const bigBody = 'x'.repeat(256);
    const r1 = await fetch(`${proxy.baseUrl}/v1internal:generateContent`, {
      body: bigBody,
      headers: { authorization: `Bearer ${proxy.runToken}` },
      method: 'POST',
    });
    expect(r1.status).toBe(401);
    expect(renewToken).toHaveBeenCalledTimes(1);

    const r2 = await fetch(`${proxy.baseUrl}/v1internal:generateContent`, {
      body: bigBody,
      headers: { authorization: `Bearer ${proxy.runToken}` },
      method: 'POST',
    });
    expect(r2.status).toBe(200);
    expect(seen).toEqual([
      { auth: 'Bearer ya29.old', bodyLength: 256 },
      { auth: 'Bearer ya29.next', bodyLength: 256 },
    ]);
  });

  it('calls the managed renewal endpoint with the live managed device JWT, never the child operation JWT', async () => {
    let clock = T0;
    let currentManagedJwt = 'managed-jwt-v1';
    const renewCalls: { auth: string | null; body: unknown; url: string }[] = [];
    const upstreamTokens: string[] = [];

    const proxy = await startAntigravityOAuthLocalProxy(
      { expiresAt: iso(T0 + ONE_HOUR), token: 'ya29.v0', type: 'antigravity-oauth-local-proxy' },
      {
        fetch: async (input, init) => {
          const url =
            typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          const headers = new Headers(init?.headers);
          if (url.endsWith(MANAGED_RENEW_RUN_CREDENTIAL_PATH)) {
            const body = JSON.parse(String(init?.body ?? '{}'));
            renewCalls.push({ auth: headers.get('authorization'), body, url });
            const nextToken = renewCalls.length === 1 ? 'ya29.v1' : 'ya29.v2';
            return new Response(
              JSON.stringify({ expiresAt: iso(clock + ONE_HOUR), token: nextToken }),
              { headers: { 'content-type': 'application/json' }, status: 200 },
            );
          }
          expect(url).toBe(`${DEFAULT_ANTIGRAVITY_CLOUD_CODE_UPSTREAM}/v1internal:generateContent`);
          upstreamTokens.push(headers.get('authorization') ?? '');
          return new Response('{}', {
            headers: { 'content-type': 'application/json' },
            status: 200,
          });
        },
        getManagedAuthToken: () => currentManagedJwt,
        now: () => clock,
        operationId: 'op_antigravity_1',
        reportAuthToken: 'child-operation-jwt-must-not-be-used',
        reportServerUrl: 'https://api.lobehub.com',
      },
    );

    // Hour 1: trigger blocking renewal with managed-jwt-v1.
    clock = T0 + 59 * 60 * 1000;
    const r1 = await fetch(`${proxy.baseUrl}/v1internal:generateContent`, {
      body: '{}',
      headers: { authorization: `Bearer ${proxy.runToken}` },
      method: 'POST',
    });
    expect(r1.status).toBe(200);

    // ManagedTokenSession rotated the daemon JWT before hour 2.
    currentManagedJwt = 'managed-jwt-v2';
    clock += 59 * 60 * 1000;
    const r2 = await fetch(`${proxy.baseUrl}/v1internal:generateContent`, {
      body: '{}',
      headers: { authorization: `Bearer ${proxy.runToken}` },
      method: 'POST',
    });
    expect(r2.status).toBe(200);

    expect(upstreamTokens).toEqual(['Bearer ya29.v1', 'Bearer ya29.v2']);
    expect(renewCalls).toEqual([
      {
        auth: 'Bearer managed-jwt-v1',
        body: {
          forceRefresh: false,
          operationId: 'op_antigravity_1',
          previousExpiresAt: iso(T0 + ONE_HOUR),
          provider: 'antigravity',
        },
        url: `https://api.lobehub.com${MANAGED_RENEW_RUN_CREDENTIAL_PATH}`,
      },
      {
        auth: 'Bearer managed-jwt-v2',
        body: {
          forceRefresh: false,
          operationId: 'op_antigravity_1',
          previousExpiresAt: iso(T0 + 59 * 60 * 1000 + ONE_HOUR),
          provider: 'antigravity',
        },
        url: `https://api.lobehub.com${MANAGED_RENEW_RUN_CREDENTIAL_PATH}`,
      },
    ]);
  });

  it('latches fatal renewal refusal and retries after transient failures', async () => {
    let clock = T0;
    let attempt = 0;
    const renewToken = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) return undefined; // transient 503
      throw new LocalProxyRenewalFatalError(403);
    });

    const proxy = await startAntigravityOAuthLocalProxy(
      { expiresAt: iso(T0 + ONE_HOUR), token: 'ya29.init', type: 'antigravity-oauth-local-proxy' },
      {
        fetch: async () =>
          new Response('{}', { headers: { 'content-type': 'application/json' }, status: 200 }),
        now: () => clock,
        renewToken,
      },
    );

    // 1 minute left: first renewal fails transiently, still serves with the still-valid token.
    clock = T0 + 59 * 60 * 1000;
    const r1 = await fetch(`${proxy.baseUrl}/v1internal:generateContent`, {
      body: '{}',
      headers: { authorization: `Bearer ${proxy.runToken}` },
      method: 'POST',
    });
    expect(r1.status).toBe(200);
    expect(renewToken).toHaveBeenCalledTimes(1);

    // Past expiry: second attempt hits fatal 403 and latches; subsequent requests do not retry.
    clock = T0 + ONE_HOUR + 1000;
    const r2 = await fetch(`${proxy.baseUrl}/v1internal:generateContent`, {
      body: '{}',
      headers: { authorization: `Bearer ${proxy.runToken}` },
      method: 'POST',
    });
    expect(r2.status).toBe(401);
    expect(renewToken).toHaveBeenCalledTimes(2);

    const r3 = await fetch(`${proxy.baseUrl}/v1internal:generateContent`, {
      body: '{}',
      headers: { authorization: `Bearer ${proxy.runToken}` },
      method: 'POST',
    });
    expect(r3.status).toBe(401);
    expect(renewToken).toHaveBeenCalledTimes(2);
  });
});
