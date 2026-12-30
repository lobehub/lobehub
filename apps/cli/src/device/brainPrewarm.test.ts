import { describe, expect, it, vi } from 'vitest';

import { prewarmBrainHandPool } from './brainPrewarm';

describe('prewarmBrainHandPool', () => {
  it('resolves target, starts pool host, warms cache, and opens pooled session concurrently', async () => {
    const auth = {
      serverUrl: 'https://api.lobehub.com',
      token: 'jwt-token',
      tokenType: 'jwt' as const,
    };
    const cacheEntries = [
      { expiresAt: Date.now() + 60_000, key: 'gw:abc', value: 'https://gw.test' },
    ];
    const resolveAuth = vi.fn().mockResolvedValue(auth);
    const resolveTarget = vi.fn().mockResolvedValue({
      cacheEntries,
      gatewayUrl: 'https://gw.test',
      ok: true,
      token: 'exec-token',
    });
    const ensureHost = vi.fn().mockResolvedValue(undefined);
    const warmCache = vi.fn().mockResolvedValue(undefined);
    const prewarmSession = vi.fn().mockResolvedValue(true);

    const ok = await prewarmBrainHandPool(
      {
        handDeviceId: 'dev-hand-1',
        handDeviceWorkspaceId: 'ws_1',
        handWorkingDirectory: '/home/user/app',
        mode: 'local-system',
      },
      { ensureHost, prewarmSession, resolveAuth, resolveTarget, warmCache },
    );

    expect(ok).toBe(true);
    expect(ensureHost).toHaveBeenCalledTimes(1);
    expect(resolveTarget).toHaveBeenCalledWith({
      auth,
      deviceId: 'dev-hand-1',
      poolOptions: undefined,
      workspaceId: 'ws_1',
    });
    expect(warmCache).toHaveBeenCalledWith(cacheEntries, undefined);
    expect(prewarmSession).toHaveBeenCalledWith({
      deviceId: 'dev-hand-1',
      gatewayUrl: 'https://gw.test',
      poolOptions: undefined,
      token: 'exec-token',
      workspaceId: 'ws_1',
    });
  });

  it('skips non-local-system brainExec targets and swallows errors without throwing', async () => {
    expect(await prewarmBrainHandPool(undefined)).toBe(false);
    expect(await prewarmBrainHandPool({ mode: 'cloud-sandbox' })).toBe(false);
    expect(await prewarmBrainHandPool({ mode: 'none' })).toBe(false);

    const ok = await prewarmBrainHandPool(
      { handDeviceId: 'dev-1', mode: 'local-system' },
      {
        ensureHost: vi.fn().mockRejectedValue(new Error('boom')),
        resolveAuth: vi.fn().mockResolvedValue({
          serverUrl: 'https://api.lobehub.com',
          token: 'jwt',
          tokenType: 'jwt',
        }),
        resolveTarget: vi.fn().mockResolvedValue({ detail: 'offline', kind: 'gateway', ok: false }),
      },
    );
    expect(ok).toBe(false);
  });
});
