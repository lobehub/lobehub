import { readFile } from 'node:fs/promises';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearClaudeCodeTokenProbeCache,
  fetchClaudeCodeQuota,
  hasClaudeCodeLogin,
} from './quotaSampler';

vi.mock('node:fs/promises', () => ({
  readFile: vi.fn(),
}));

vi.mock('node:child_process', () => ({
  execFile: vi.fn((_cmd, _args, _opts, callback) => callback(new Error('no keychain'), '', '')),
}));

vi.mock('node:os', () => ({
  homedir: () => '/home/test',
}));

const NOW = new Date('2026-12-01T12:00:00Z').getTime();
const SESSION_RESET_S = Math.floor(NOW / 1000) + 3600;
const WEEKLY_RESET_S = Math.floor(NOW / 1000) + 3 * 86_400;

const AGENT_TOKEN = 'sk-ant-oat01-agent-secret';
const SETTINGS_TOKEN = 'sk-ant-oat01-settings-secret';
const PROCESS_TOKEN = 'sk-ant-oat01-process-secret';

const quotaHeaders = (extra: Record<string, string> = {}) => ({
  'anthropic-ratelimit-unified-5h-reset': String(SESSION_RESET_S),
  'anthropic-ratelimit-unified-5h-status': 'allowed',
  'anthropic-ratelimit-unified-5h-utilization': '0.04',
  'anthropic-ratelimit-unified-7d-reset': String(WEEKLY_RESET_S),
  'anthropic-ratelimit-unified-7d-status': 'allowed',
  'anthropic-ratelimit-unified-7d-utilization': '0.3',
  ...extra,
});

const response = (status: number, headers: Record<string, string> = {}, body = '{}') =>
  new Response(body, { headers, status });

/** Files by absolute path; anything else is ENOENT. */
const mockFiles = (files: Record<string, string>) => {
  vi.mocked(readFile).mockImplementation((async (file: string) => {
    if (file in files) return files[file];
    throw new Error('ENOENT');
  }) as unknown as typeof readFile);
};

const settingsWithToken = (token: string) =>
  JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: token }, model: 'opus' });

const credentialsJson = (accessToken: string, expiresAt: number) =>
  JSON.stringify({ claudeAiOauth: { accessToken, expiresAt } });

const authHeaderOfCall = (index = 0) => {
  const init = vi.mocked(fetch).mock.calls[index][1] as RequestInit;
  return (init.headers as Record<string, string>).Authorization;
};

describe('fetchClaudeCodeQuota with CLAUDE_CODE_OAUTH_TOKEN', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    vi.stubGlobal('fetch', vi.fn());
    vi.stubEnv('CLAUDE_CONFIG_DIR', '');
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', '');
    vi.mocked(readFile).mockReset();
    mockFiles({});
    clearClaudeCodeTokenProbeCache();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  describe('token resolution', () => {
    it('uses the agent env token first, over settings.json and the process env', async () => {
      vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', PROCESS_TOKEN);
      mockFiles({ '/profile/settings.json': settingsWithToken(SETTINGS_TOKEN) });
      vi.mocked(fetch).mockResolvedValue(response(200, quotaHeaders()));

      const snapshot = await fetchClaudeCodeQuota({
        env: { CLAUDE_CODE_OAUTH_TOKEN: AGENT_TOKEN, CLAUDE_CONFIG_DIR: '/profile' },
      });

      expect(snapshot.status).toBe('ok');
      expect(authHeaderOfCall()).toBe(`Bearer ${AGENT_TOKEN}`);
    });

    it('reads the token from the profile settings.json env before the process env', async () => {
      vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', PROCESS_TOKEN);
      mockFiles({ '/profile/settings.json': settingsWithToken(SETTINGS_TOKEN) });
      vi.mocked(fetch).mockResolvedValue(response(200, quotaHeaders()));

      const snapshot = await fetchClaudeCodeQuota({ env: { CLAUDE_CONFIG_DIR: '/profile' } });

      expect(snapshot.status).toBe('ok');
      expect(authHeaderOfCall()).toBe(`Bearer ${SETTINGS_TOKEN}`);
    });

    it('reads settings.json from ~/.claude when no config dir is configured', async () => {
      mockFiles({ '/home/test/.claude/settings.json': settingsWithToken(SETTINGS_TOKEN) });
      vi.mocked(fetch).mockResolvedValue(response(200, quotaHeaders()));

      await fetchClaudeCodeQuota();

      expect(authHeaderOfCall()).toBe(`Bearer ${SETTINGS_TOKEN}`);
    });

    it('falls back to the token inherited from the process env', async () => {
      vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', PROCESS_TOKEN);
      vi.mocked(fetch).mockResolvedValue(response(200, quotaHeaders()));

      const snapshot = await fetchClaudeCodeQuota();

      expect(snapshot.status).toBe('ok');
      expect(authHeaderOfCall()).toBe(`Bearer ${PROCESS_TOKEN}`);
    });

    it('ignores the expired credentials file once a token is present', async () => {
      mockFiles({
        '/profile/.credentials.json': credentialsJson('stale-access', NOW - 1000),
        '/profile/settings.json': settingsWithToken(SETTINGS_TOKEN),
      });
      vi.mocked(fetch).mockResolvedValue(response(200, quotaHeaders()));

      const snapshot = await fetchClaudeCodeQuota({ env: { CLAUDE_CONFIG_DIR: '/profile' } });

      expect(snapshot.status).toBe('ok');
      expect(readFile).not.toHaveBeenCalledWith('/profile/.credentials.json', 'utf8');
    });

    it('probes with one minimal Claude Code Messages request', async () => {
      vi.mocked(fetch).mockResolvedValue(response(200, quotaHeaders()));

      await fetchClaudeCodeQuota({ env: { CLAUDE_CODE_OAUTH_TOKEN: AGENT_TOKEN } });

      expect(fetch).toHaveBeenCalledTimes(1);
      const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://api.anthropic.com/v1/messages');
      expect(init.method).toBe('POST');
      expect(JSON.parse(init.body as string)).toMatchObject({ max_tokens: 1 });
      expect(init.headers).toMatchObject({
        'anthropic-beta': expect.stringContaining('oauth-2025-04-20'),
        'anthropic-version': '2023-06-01',
      });
    });
  });

  describe('rate-limit headers', () => {
    it('maps the 5h and 7d headers onto session and weekly windows', async () => {
      vi.mocked(fetch).mockResolvedValue(response(200, quotaHeaders()));

      const snapshot = await fetchClaudeCodeQuota({
        env: { CLAUDE_CODE_OAUTH_TOKEN: AGENT_TOKEN },
      });

      expect(snapshot).toMatchObject({
        error: null,
        scopedWeekly: null,
        session: { resetsAt: SESSION_RESET_S * 1000, usedPercent: 4, windowMinutes: 300 },
        status: 'ok',
        weekly: { resetsAt: WEEKLY_RESET_S * 1000, usedPercent: 30 },
      });
      expect(snapshot.readings?.map((r) => r.limitType)).toEqual(['session', 'weekly_all']);
    });

    it('maps a model-scoped weekly header onto scopedWeekly', async () => {
      vi.mocked(fetch).mockResolvedValue(
        response(
          200,
          quotaHeaders({
            'anthropic-ratelimit-unified-7d_opus-reset': String(WEEKLY_RESET_S),
            'anthropic-ratelimit-unified-7d_opus-utilization': '0.55',
          }),
        ),
      );

      const snapshot = await fetchClaudeCodeQuota({
        env: { CLAUDE_CODE_OAUTH_TOKEN: AGENT_TOKEN },
      });

      expect(snapshot.scopedWeekly).toEqual({
        modelName: 'Opus',
        window: expect.objectContaining({ usedPercent: 55 }),
      });
    });

    it('leaves out a window whose utilization header is missing', async () => {
      const headers = quotaHeaders();
      delete (headers as Record<string, string>)['anthropic-ratelimit-unified-7d-utilization'];
      vi.mocked(fetch).mockResolvedValue(response(200, headers));

      const snapshot = await fetchClaudeCodeQuota({
        env: { CLAUDE_CODE_OAUTH_TOKEN: AGENT_TOKEN },
      });

      expect(snapshot.status).toBe('ok');
      expect(snapshot.session?.usedPercent).toBe(4);
      expect(snapshot.weekly).toBeNull();
    });

    it('returns an error when a 200 carries no quota headers', async () => {
      vi.mocked(fetch).mockResolvedValue(response(200));

      const snapshot = await fetchClaudeCodeQuota({
        env: { CLAUDE_CODE_OAUTH_TOKEN: AGENT_TOKEN },
      });

      expect(snapshot.status).toBe('error');
    });

    it('still reports the quota when a 429 carries the headers', async () => {
      vi.mocked(fetch).mockResolvedValue(
        response(
          429,
          quotaHeaders({
            'anthropic-ratelimit-unified-5h-status': 'rejected',
            'anthropic-ratelimit-unified-5h-utilization': '1',
          }),
        ),
      );

      const snapshot = await fetchClaudeCodeQuota({
        env: { CLAUDE_CODE_OAUTH_TOKEN: AGENT_TOKEN },
      });

      expect(snapshot.status).toBe('ok');
      expect(snapshot.session?.usedPercent).toBe(100);
      expect(snapshot.readings?.[0]).toMatchObject({ limitType: 'session', rateLimited: true });
    });

    it('returns an error for a 429 without quota headers', async () => {
      vi.mocked(fetch).mockResolvedValue(response(429));

      const snapshot = await fetchClaudeCodeQuota({
        env: { CLAUDE_CODE_OAUTH_TOKEN: AGENT_TOKEN },
      });

      expect(snapshot.status).toBe('error');
      expect(snapshot.error).toContain('429');
    });
  });

  describe('errors', () => {
    it.each([401, 403])('reports a rejected token (%i) as expired credentials', async (status) => {
      vi.mocked(fetch).mockResolvedValue(
        response(status, {}, JSON.stringify({ error: { type: 'authentication_error' } })),
      );

      const snapshot = await fetchClaudeCodeQuota({
        env: { CLAUDE_CODE_OAUTH_TOKEN: AGENT_TOKEN },
      });

      expect(snapshot).toMatchObject({ reason: 'credentials-expired', status: 'unavailable' });
    });

    it('reports a network-level 403 as a blocked request', async () => {
      vi.mocked(fetch).mockResolvedValue(
        response(403, {}, JSON.stringify({ error: { type: 'forbidden' } })),
      );

      const snapshot = await fetchClaudeCodeQuota({
        env: { CLAUDE_CODE_OAUTH_TOKEN: AGENT_TOKEN },
      });

      expect(snapshot).toMatchObject({ reason: 'request-blocked', status: 'unavailable' });
    });

    it('returns an error snapshot for a 5xx', async () => {
      vi.mocked(fetch).mockResolvedValue(response(529, quotaHeaders()));

      const snapshot = await fetchClaudeCodeQuota({
        env: { CLAUDE_CODE_OAUTH_TOKEN: AGENT_TOKEN },
      });

      expect(snapshot).toMatchObject({ error: 'Anthropic API returned 529', status: 'error' });
    });

    it('returns an error snapshot when the probe times out', async () => {
      vi.mocked(fetch).mockImplementation(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            (init as RequestInit).signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            );
          }),
      );

      const pending = fetchClaudeCodeQuota({ env: { CLAUDE_CODE_OAUTH_TOKEN: AGENT_TOKEN } });
      await vi.advanceTimersByTimeAsync(10_000);

      expect(await pending).toMatchObject({
        error: 'Anthropic API request timed out',
        status: 'error',
      });
    });

    it('never puts the token in the snapshot', async () => {
      const outcomes = [response(401), response(429), response(500), response(200, quotaHeaders())];
      for (const outcome of outcomes) {
        vi.mocked(fetch).mockResolvedValueOnce(outcome);
        const snapshot = await fetchClaudeCodeQuota({
          env: { CLAUDE_CODE_OAUTH_TOKEN: AGENT_TOKEN },
          force: true,
        });
        expect(JSON.stringify(snapshot)).not.toContain(AGENT_TOKEN);
      }
    });
  });

  describe('account identity', () => {
    const claudeJson = (organizationUuid: string, organizationType = 'claude_max') =>
      JSON.stringify({
        oauthAccount: {
          accountUuid: 'acc-a',
          emailAddress: 'a@example.com',
          organizationType,
          organizationUuid,
        },
      });

    it.each(['claude_pro', 'claude_max', 'claude_ultra'])(
      'keeps the identity of an individual %s plan in the matching org',
      async (organizationType) => {
        mockFiles({
          '/profile/.claude.json': claudeJson('org-a', organizationType),
          '/profile/settings.json': settingsWithToken(SETTINGS_TOKEN),
        });
        vi.mocked(fetch).mockResolvedValue(
          response(200, quotaHeaders({ 'anthropic-organization-id': 'org-a' })),
        );

        const snapshot = await fetchClaudeCodeQuota({ env: { CLAUDE_CONFIG_DIR: '/profile' } });

        expect(snapshot.identity).toMatchObject({ externalAccountId: 'acc-a' });
      },
    );

    it('drops the identity in a shared team organization, which names no account', async () => {
      mockFiles({
        '/profile/.claude.json': claudeJson('org-a', 'claude_team'),
        '/profile/settings.json': settingsWithToken(SETTINGS_TOKEN),
      });
      vi.mocked(fetch).mockResolvedValue(
        response(200, quotaHeaders({ 'anthropic-organization-id': 'org-a' })),
      );

      const snapshot = await fetchClaudeCodeQuota({ env: { CLAUDE_CONFIG_DIR: '/profile' } });

      expect(snapshot.status).toBe('ok');
      expect(snapshot.identity).toBeNull();
    });

    it('probes a token shared by several profiles once, attributing it per profile', async () => {
      mockFiles({
        '/a/.claude.json': claudeJson('org-a'),
        '/a/settings.json': settingsWithToken(SETTINGS_TOKEN),
        '/b/.claude.json': JSON.stringify({
          oauthAccount: {
            accountUuid: 'acc-b',
            organizationType: 'claude_max',
            organizationUuid: 'org-b',
          },
        }),
        '/b/settings.json': settingsWithToken(SETTINGS_TOKEN),
      });
      vi.mocked(fetch).mockResolvedValue(
        response(200, quotaHeaders({ 'anthropic-organization-id': 'org-a' })),
      );

      const [a, b] = await Promise.all([
        fetchClaudeCodeQuota({ env: { CLAUDE_CONFIG_DIR: '/a' } }),
        fetchClaudeCodeQuota({ env: { CLAUDE_CONFIG_DIR: '/b' } }),
      ]);
      const again = await fetchClaudeCodeQuota({ env: { CLAUDE_CONFIG_DIR: '/b' } });

      expect(fetch).toHaveBeenCalledTimes(1);
      expect(a.identity).toMatchObject({ externalAccountId: 'acc-a' });
      expect(b.identity).toBeNull();
      expect(again.session?.usedPercent).toBe(4);
    });

    it('re-probes a cached token on a forced refresh', async () => {
      vi.mocked(fetch).mockImplementation(async () => response(200, quotaHeaders()));

      await fetchClaudeCodeQuota({ env: { CLAUDE_CODE_OAUTH_TOKEN: AGENT_TOKEN } });
      await fetchClaudeCodeQuota({ env: { CLAUDE_CODE_OAUTH_TOKEN: AGENT_TOKEN }, force: true });

      expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('keeps the profile identity when the token answers for the same organization', async () => {
      mockFiles({
        '/profile/.claude.json': claudeJson('org-a'),
        '/profile/settings.json': settingsWithToken(SETTINGS_TOKEN),
      });
      vi.mocked(fetch).mockResolvedValue(
        response(200, quotaHeaders({ 'anthropic-organization-id': 'org-a' })),
      );

      const snapshot = await fetchClaudeCodeQuota({ env: { CLAUDE_CONFIG_DIR: '/profile' } });

      expect(snapshot.identity).toMatchObject({ externalAccountId: 'acc-a' });
    });

    it('drops the profile identity when the token belongs to another organization', async () => {
      mockFiles({
        '/profile/.claude.json': claudeJson('org-a'),
        '/profile/settings.json': settingsWithToken(SETTINGS_TOKEN),
      });
      vi.mocked(fetch).mockResolvedValue(
        response(200, quotaHeaders({ 'anthropic-organization-id': 'org-b' })),
      );

      const snapshot = await fetchClaudeCodeQuota({ env: { CLAUDE_CONFIG_DIR: '/profile' } });

      expect(snapshot.status).toBe('ok');
      expect(snapshot.identity).toBeNull();
    });

    it('drops the profile identity when the response does not name an organization', async () => {
      mockFiles({
        '/profile/.claude.json': claudeJson('org-a'),
        '/profile/settings.json': settingsWithToken(SETTINGS_TOKEN),
      });
      vi.mocked(fetch).mockResolvedValue(response(200, quotaHeaders()));

      const snapshot = await fetchClaudeCodeQuota({ env: { CLAUDE_CONFIG_DIR: '/profile' } });

      expect(snapshot.identity).toBeNull();
    });

    it('drops the profile identity when the login has no organization', async () => {
      mockFiles({
        '/profile/.claude.json': JSON.stringify({ oauthAccount: { accountUuid: 'acc-a' } }),
        '/profile/settings.json': settingsWithToken(SETTINGS_TOKEN),
      });
      vi.mocked(fetch).mockResolvedValue(
        response(200, quotaHeaders({ 'anthropic-organization-id': 'org-a' })),
      );

      const snapshot = await fetchClaudeCodeQuota({ env: { CLAUDE_CONFIG_DIR: '/profile' } });

      expect(snapshot.identity).toBeNull();
    });
  });

  it('keeps using the usage API when no token is configured', async () => {
    mockFiles({
      '/home/test/.claude/.credentials.json': credentialsJson('access', NOW + 3_600_000),
    });
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ five_hour: { resets_at: null, utilization: 12 } }), {
        status: 200,
      }),
    );

    const snapshot = await fetchClaudeCodeQuota();

    expect(vi.mocked(fetch).mock.calls[0][0]).toBe('https://api.anthropic.com/api/oauth/usage');
    expect(authHeaderOfCall()).toBe('Bearer access');
    expect(snapshot.session?.usedPercent).toBe(12);
  });

  // Desktop account profiles symlink one shared settings.json, so a token there
  // says nothing about which account a profile's own `.claude.json` names.
  it('does not count a settings.json token as a profile login', async () => {
    mockFiles({ '/profile/settings.json': settingsWithToken(SETTINGS_TOKEN) });

    await expect(hasClaudeCodeLogin({ env: { CLAUDE_CONFIG_DIR: '/profile' } })).resolves.toBe(
      false,
    );
  });
});
