import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { SignJWT } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  execTokenCacheKeyFor,
  gatewayCacheKeyFor,
  invalidateCachedDeviceTarget,
  resolveCachedDeviceTarget,
  warmDeviceTargetCache,
} from './cachedTarget';
import { getPoolCache, RbepPoolHost } from './rbepPool';

const makeJwt = (expSecondsFromNow: number, extraClaims: Record<string, unknown> = {}) =>
  new SignJWT({ sub: 'user-1', ...extraClaims })
    .setProtectedHeader({ alg: 'HS256' })
    .setExpirationTime(Math.floor(Date.now() / 1000) + expSecondsFromNow)
    .sign(new TextEncoder().encode('test-secret-key-for-cached-target-tests'));

describe('resolveCachedDeviceTarget', () => {
  const hosts: RbepPoolHost[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const host of hosts.splice(0)) {
      await host.stop();
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { force: true, recursive: true });
    }
  });

  it('caches discovered gatewayUrl and workspace exec token in RbepPoolHost memory and skips HTTP on warm calls', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rbep-cache-test-'));
    tempDirs.push(home);
    const host = new RbepPoolHost({ home, keepaliveMs: 0, version: '0.1.68-test' });
    hosts.push(host);
    expect(await host.start()).toBe(true);

    const auth = {
      serverUrl: 'https://api.lobehub.com',
      token: 'caller-jwt-token',
      tokenType: 'jwt' as const,
    };
    const mintedToken = await makeJwt(300);

    const resolveGatewayFn = vi.fn().mockResolvedValue({
      endpoint: { source: 'server', url: 'https://gw.lobehub.com' },
      ok: true,
    });
    const resolveExecTokenFn = vi.fn().mockResolvedValue(mintedToken);

    // 1. Cold call: resolves both gateway and workspace exec token.
    const first = await resolveCachedDeviceTarget(
      {
        auth,
        deviceId: 'dev-cloud-1',
        poolOptions: { home },
        workspaceId: 'ws-1',
      },
      { resolveExecTokenFn, resolveGatewayFn },
    );
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error('expected ok');
    expect(first.gatewayUrl).toBe('https://gw.lobehub.com');
    expect(first.token).toBe(mintedToken);
    expect(resolveGatewayFn).toHaveBeenCalledTimes(1);
    expect(resolveExecTokenFn).toHaveBeenCalledTimes(1);

    await warmDeviceTargetCache(first.cacheEntries, { home });

    // 2. Warm call: hits RbepPoolHost memory cache with ZERO HTTP calls.
    const second = await resolveCachedDeviceTarget(
      {
        auth,
        deviceId: 'dev-cloud-1',
        poolOptions: { home },
        workspaceId: 'ws-1',
      },
      { resolveExecTokenFn, resolveGatewayFn },
    );
    expect(second.ok).toBe(true);
    if (!second.ok) throw new Error('expected ok');
    expect(second.gatewayUrl).toBe('https://gw.lobehub.com');
    expect(second.token).toBe(mintedToken);
    expect(second.cacheEntries).toHaveLength(0);
    expect(resolveGatewayFn).toHaveBeenCalledTimes(1);
    expect(resolveExecTokenFn).toHaveBeenCalledTimes(1);

    // 3. Invalidate clears both keys from pool host memory.
    await invalidateCachedDeviceTarget(
      { auth, deviceId: 'dev-cloud-1', workspaceId: 'ws-1' },
      { home },
    );
    const afterDelete = await getPoolCache(
      [
        gatewayCacheKeyFor(auth.serverUrl),
        execTokenCacheKeyFor({ auth, deviceId: 'dev-cloud-1', workspaceId: 'ws-1' }),
      ],
      { home },
    );
    expect(afterDelete).toEqual({});
  });

  it('does not cache tokens that are nearly expired', async () => {
    const auth = {
      serverUrl: 'https://api.lobehub.com',
      token: 'caller-jwt-token',
      tokenType: 'jwt' as const,
    };
    const expiringSoon = await makeJwt(20); // less than 30s skew + 15s min

    const result = await resolveCachedDeviceTarget(
      {
        auth,
        deviceId: 'dev-cloud-1',
        gatewayOverride: 'https://gw.override.test',
        workspaceId: 'ws-1',
      },
      {
        getCache: vi.fn().mockResolvedValue({}),
        resolveExecTokenFn: vi.fn().mockResolvedValue(expiringSoon),
        resolveGatewayFn: vi.fn().mockResolvedValue({
          endpoint: { source: 'override', url: 'https://gw.override.test' },
          ok: true,
        }),
        setCache: vi.fn().mockResolvedValue(undefined),
      },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.cacheEntries).toEqual([]);
    }
  });

  it('excludes single_use exec tokens from the reusable cache', async () => {
    const auth = {
      serverUrl: 'https://api.lobehub.com',
      token: 'caller-jwt-token',
      tokenType: 'jwt' as const,
    };
    const singleUseToken = await makeJwt(300, { single_use: true });
    const setCache = vi.fn().mockResolvedValue(undefined);

    const result = await resolveCachedDeviceTarget(
      {
        auth,
        deviceId: 'dev-cloud-1',
        gatewayOverride: 'https://gw.override.test',
        workspaceId: 'ws-1',
      },
      {
        getCache: vi.fn().mockResolvedValue({}),
        resolveExecTokenFn: vi.fn().mockResolvedValue(singleUseToken),
        resolveGatewayFn: vi.fn().mockResolvedValue({
          endpoint: { source: 'override', url: 'https://gw.override.test' },
          ok: true,
        }),
        setCache,
      },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.token).toBe(singleUseToken);
      expect(result.cacheEntries).toEqual([]);
    }
    expect(setCache).not.toHaveBeenCalled();
  });

  it('computes remaining TTL from absolute expiresAt when warming cache after a long command', async () => {
    const auth = {
      serverUrl: 'https://api.lobehub.com',
      token: 'caller-jwt-token',
      tokenType: 'jwt' as const,
    };
    const baseNow = Date.now();
    const mintedToken = await makeJwt(300);
    const setCache = vi.fn().mockResolvedValue(undefined);

    const result = await resolveCachedDeviceTarget(
      {
        auth,
        deviceId: 'dev-cloud-1',
        gatewayOverride: 'https://gw.override.test',
        workspaceId: 'ws-1',
      },
      {
        getCache: vi.fn().mockResolvedValue({}),
        now: () => baseNow,
        resolveExecTokenFn: vi.fn().mockResolvedValue(mintedToken),
        resolveGatewayFn: vi.fn().mockResolvedValue({
          endpoint: { source: 'override', url: 'https://gw.override.test' },
          ok: true,
        }),
        setCache: vi.fn().mockResolvedValue(undefined),
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected ok');
    expect(result.cacheEntries).toHaveLength(1);

    // After 2 minutes, only the remaining ~2 minutes should be stored.
    await warmDeviceTargetCache(result.cacheEntries, undefined, {
      now: () => baseNow + 120_000,
      setCache,
    });
    expect(setCache).toHaveBeenCalledTimes(1);
    const warmEntries = setCache.mock.calls[0]?.[0];
    expect(warmEntries).toHaveLength(1);
    expect(warmEntries[0].ttlMs).toBeGreaterThan(100_000);
    expect(warmEntries[0].ttlMs).toBeLessThanOrEqual(120_000);

    // After 6 minutes (past token expiry), warming skips writing the expired token entirely.
    setCache.mockClear();
    await warmDeviceTargetCache(result.cacheEntries, undefined, {
      now: () => baseNow + 360_000,
      setCache,
    });
    expect(setCache).not.toHaveBeenCalled();
  });

  it('forwards go-v1 gateway engine to resolveExecToken and never caches go-v1 terminal tickets', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rbep-cache-go-test-'));
    tempDirs.push(home);
    const host = new RbepPoolHost({ home, keepaliveMs: 0, version: '0.1.68-test' });
    hosts.push(host);
    expect(await host.start()).toBe(true);

    const auth = {
      serverUrl: 'https://api.lobehub.com',
      token: 'caller-jwt-token',
      tokenType: 'jwt' as const,
    };
    const ticket1 = await makeJwt(300);
    const ticket2 = await makeJwt(300);
    const resolveGatewayFn = vi.fn().mockResolvedValue({
      endpoint: { engine: 'go-v1', source: 'server', url: 'https://go-gw.lobehub.com' },
      ok: true,
    });
    const resolveExecTokenFn = vi
      .fn()
      .mockResolvedValueOnce(ticket1)
      .mockResolvedValueOnce(ticket2);

    const first = await resolveCachedDeviceTarget(
      { auth, deviceId: 'dev-1', poolOptions: { home }, workspaceId: 'ws-1' },
      { resolveExecTokenFn, resolveGatewayFn },
    );
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error('expected ok');
    expect(first.gatewayUrl).toBe('https://go-gw.lobehub.com');
    expect(first.token).toBe(ticket1);
    expect(resolveExecTokenFn).toHaveBeenLastCalledWith(
      auth,
      { deviceId: 'dev-1', engine: 'go-v1', workspaceId: 'ws-1' },
      undefined,
    );
    // Only the gateway entry is cached, not the single-terminal go-v1 ticket.
    expect(first.cacheEntries).toHaveLength(1);
    expect(first.cacheEntries[0]?.key).toBe(gatewayCacheKeyFor(auth.serverUrl));
    await warmDeviceTargetCache(first.cacheEntries, { home });

    const second = await resolveCachedDeviceTarget(
      { auth, deviceId: 'dev-1', poolOptions: { home }, workspaceId: 'ws-1' },
      { resolveExecTokenFn, resolveGatewayFn },
    );
    expect(second.ok).toBe(true);
    if (!second.ok) throw new Error('expected ok');
    expect(second.gatewayUrl).toBe('https://go-gw.lobehub.com');
    expect(second.token).toBe(ticket2);
    expect(resolveGatewayFn).toHaveBeenCalledTimes(1);
    expect(resolveExecTokenFn).toHaveBeenCalledTimes(2);
    expect(resolveExecTokenFn).toHaveBeenLastCalledWith(
      auth,
      { deviceId: 'dev-1', engine: 'go-v1', workspaceId: 'ws-1' },
      undefined,
    );
  });
});
