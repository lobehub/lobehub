import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { redisService } from './index';

const { del, get, set } = vi.hoisted(() => ({ del: vi.fn(), get: vi.fn(), set: vi.fn() }));
vi.mock('./client', () => ({ getRedisServiceClient: async () => ({ del, get, set }) }));

describe('Redis domain service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    get.mockResolvedValue(null);
    set.mockResolvedValue('OK');
  });

  describe('what a device says about itself', () => {
    const scope = { deviceId: 'd', userId: 'u', workspaceId: 'w' };
    const key = 'device_system_info:v2:u:w:d';
    const dayMs = 24 * 60 * 60 * 1000;
    const now = new Date('2026-01-02T00:00:00Z').getTime();
    const known = (ageMs: number, info?: object) =>
      get.mockResolvedValue(JSON.stringify({ at: now - ageMs, info }));
    /** A device that answers after a while. */
    const device = (afterMs: number, info?: { arch: string }) =>
      vi.fn(() => new Promise<any>((resolve) => void setTimeout(() => resolve(info), afterMs)));
    /** The answer, and how long a send waited for it. */
    const ask = async (fetch: () => Promise<any>, maxAgeMs?: number) => {
      const answer = redisService.deviceSystemInfo
        .remember(scope, fetch, maxAgeMs)
        .then((info) => ({ info, waitedMs: Date.now() - now }));
      await vi.runAllTimersAsync();
      return answer;
    };

    beforeEach(() => {
      vi.useFakeTimers({ now });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('is kept per principal pool, and asked for again when it is too old', async () => {
      expect(await ask(device(100, { arch: 'arm64' }))).toEqual({
        info: { arch: 'arm64' },
        waitedMs: 100,
      });
      expect(get).toHaveBeenCalledWith(key);
      expect(set).toHaveBeenCalledWith(
        key,
        JSON.stringify({ at: now + 100, info: { arch: 'arm64' } }),
        { px: dayMs },
      );

      vi.setSystemTime(now);
      known(999, { arch: 'arm64' });
      const unasked = device(0);
      expect(await ask(unasked, 1000)).toEqual({ info: { arch: 'arm64' }, waitedMs: 0 });
      expect(unasked).not.toHaveBeenCalled();

      known(1000, { arch: 'arm64' });
      expect(await ask(device(0, { arch: 'x64' }), 1000)).toMatchObject({ info: { arch: 'x64' } });
    });

    it('is the last answer when the device is slow, and the new one the next time', async () => {
      known(dayMs / 2, { arch: 'old' });
      expect(await ask(device(8000, { arch: 'new' }))).toEqual({
        info: { arch: 'old' },
        waitedMs: 500,
      });
      expect(set).toHaveBeenCalledWith(
        key,
        JSON.stringify({ at: now + 8000, info: { arch: 'new' } }),
        { px: dayMs },
      );
    });

    it('is not replaced by a device that does not answer', async () => {
      known(dayMs / 2, { arch: 'old' });
      expect(await ask(device(20_000))).toEqual({ info: { arch: 'old' }, waitedMs: 500 });
      expect(set).toHaveBeenCalledWith(key, JSON.stringify({ at: now + 20_000 }), {
        nx: true,
        px: dayMs,
      });
    });

    it('is not replaced either when another run got it meanwhile', async () => {
      let stored: string | null = null;
      get.mockImplementation(async () => stored);
      set.mockImplementation(async (_key, value, { nx }) => {
        if (!nx || !stored) stored = value;
      });
      const other = ask(device(20_000));
      await ask(device(8000, { arch: 'arm64' }));
      await other;
      expect(JSON.parse(stored!)).toMatchObject({ info: { arch: 'arm64' } });
    });

    it('is nothing when the device says so in time', async () => {
      known(dayMs / 2, { arch: 'old' });
      expect(await ask(device(50))).toEqual({ info: undefined, waitedMs: 50 });
      expect(set).not.toHaveBeenCalled();
    });

    it('is waited for in full only once when the device never answers', async () => {
      expect(await ask(device(20_000))).toEqual({ info: undefined, waitedMs: 20_000 });
      const [[, kept]] = set.mock.calls;
      expect(JSON.parse(kept)).toEqual({ at: now + 20_000 });

      vi.setSystemTime(now);
      get.mockResolvedValue(kept);
      expect(await ask(device(20_000))).toEqual({ info: undefined, waitedMs: 500 });
      vi.setSystemTime(now);
      expect(await ask(device(100, { arch: 'arm64' }))).toEqual({
        info: { arch: 'arm64' },
        waitedMs: 100,
      });
    });

    it('is asked for when Redis fails', async () => {
      get.mockRejectedValue(new Error('down'));
      set.mockRejectedValue(new Error('down'));
      expect(await ask(device(0, { arch: 'arm64' }))).toMatchObject({ info: { arch: 'arm64' } });
    });
  });

  it("scopes an MCP device's features to its client and pool, keeping only an answer", async () => {
    const scope = { clientKinds: ['cli' as const], deviceId: 'd', userId: 'u', workspaceId: 'w' };
    await redisService.mcpDeviceRelay.rememberFeatures(scope, async () => undefined);
    expect(set).not.toHaveBeenCalled();

    await redisService.mcpDeviceRelay.rememberFeatures(scope, async () => ['apps']);
    expect(set).toHaveBeenCalledWith('mcp_device_features:v1:u:w:d:cli', JSON.stringify(['apps']), {
      px: 60_000,
    });
  });

  it("keeps a view's relay target per user, connector and device for a short while", async () => {
    const target = { apps: true, clientKinds: ['cli'], deviceId: 'd' };
    const fetch = vi.fn().mockResolvedValue(target);
    const scope = { connectorId: 'c', deviceId: 'd', userId: 'u' };
    await expect(redisService.mcpDeviceRelay.rememberTarget(scope, fetch)).resolves.toEqual(target);
    expect(set).toHaveBeenCalledWith('mcp_relay_target:v1:u:personal:c:d', JSON.stringify(target), {
      px: 15_000,
    });

    get.mockResolvedValue(JSON.stringify(target));
    await redisService.mcpDeviceRelay.rememberTarget(scope, fetch);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('does not retain empty or static skill discoveries and scopes successful reads to the connection', async () => {
    const scope = {
      connection: { createdAt: 'date', providerUserId: 'account' },
      providerId: 'github',
      userId: 'u',
    };
    await redisService.skillTools.remember(scope, async () => ({ source: 'live', tools: [] }));
    expect(set).not.toHaveBeenCalled();
    // The static fallback is served when the live probe failed; it must not be
    // pinned for the TTL, or later sends stop retrying live discovery.
    await redisService.skillTools.remember(scope, async () => ({
      source: 'static',
      tools: ['tool'],
    }));
    expect(set).not.toHaveBeenCalled();
    await redisService.skillTools.remember(scope, async () => ({
      source: 'live',
      tools: ['tool'],
    }));
    expect(set).toHaveBeenCalledWith(
      'lobehub_skill_tools:v1:u:github:date|account',
      JSON.stringify({ source: 'live', tools: ['tool'] }),
      { px: 600_000 },
    );
  });

  it('grants a rescan only to the winner of the atomic directory claim', async () => {
    const scope = { cwd: '/project', deviceId: 'd', userId: 'u' };
    expect(await redisService.workspaceRescan.claim(scope)).toBe(true);
    set.mockResolvedValue(null);
    expect(await redisService.workspaceRescan.claim(scope)).toBe(false);
    expect(set).toHaveBeenCalledWith('workspace_rescan_claim:v1:u:personal:d:/project', '1', {
      nx: true,
      px: 45_000,
    });
  });

  it('claims one webhook delivery per provider event id across instances, and releases it', async () => {
    set.mockResolvedValueOnce('OK').mockResolvedValueOnce(null);
    const scope = { eventId: 'evt_1', provider: 'agent-mail' };

    await expect(redisService.agentIdentity.claimWebhookEvent(scope, 86_400)).resolves.toBe(true);
    await expect(redisService.agentIdentity.claimWebhookEvent(scope, 86_400)).resolves.toBe(false);
    expect(set).toHaveBeenCalledWith('webhook_event:v1:agent-mail:evt_1', '1', {
      nx: true,
      px: 86_400_000,
    });

    del.mockResolvedValue(1);
    await redisService.agentIdentity.releaseWebhookEvent(scope);
    expect(del).toHaveBeenCalledWith('webhook_event:v1:agent-mail:evt_1');
  });
});
