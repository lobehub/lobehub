import { GITHUB_PUBLISHER_PROVIDER_ID } from '@lobechat/types/discover/mcpPublish';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as FormatUtils from '../../utils/format';
import { log } from '../../utils/logger';
import { normalizeGithubScopes, registerMarketGithubCommand } from './github';

const { mockConfirm, mockGetPersonalTrpcClient, mockOpenBrowser, mockPersonalClient } = vi.hoisted(
  () => ({
    mockConfirm: vi.fn(),
    mockGetPersonalTrpcClient: vi.fn(),
    mockOpenBrowser: vi.fn(),
    mockPersonalClient: {
      market: {
        mcp: {
          authorizeGithub: { mutate: vi.fn() },
          getGithubStatus: { query: vi.fn() },
          revokeGithub: { mutate: vi.fn() },
          revokeGithubPublisher: { mutate: vi.fn() },
        },
      },
    },
  }),
);

vi.mock('../../api/client', () => ({ getPersonalTrpcClient: mockGetPersonalTrpcClient }));
vi.mock('../login', () => ({ openBrowser: mockOpenBrowser }));
vi.mock('../../utils/format', async (importOriginal) => {
  const actual = await importOriginal<typeof FormatUtils>();
  return { ...actual, confirm: mockConfirm };
});

const PUBLIC_SCOPES = ['read:org', 'read:user', 'user:email'];
const PRIVATE_SCOPES = [...PUBLIC_SCOPES, 'repo'];

interface StatusOverrides {
  healthError?: string;
  healthy?: boolean;
  lastAuthorizationId?: string | null;
  lastRefreshedAt?: string | null;
  providerUsername?: string;
  supportsIsolatedPublisher?: boolean;
  supportsScopedAuth?: boolean;
}

const connectedStatus = (scopes: string[], overrides: StatusOverrides = {}) => {
  const {
    healthError,
    healthy,
    supportsIsolatedPublisher = true,
    supportsScopedAuth = true,
    ...connOverrides
  } = overrides;
  return {
    connected: true,
    connection: {
      id: 1,
      lastAuthorizationId: 'auth-prev-0000000000000000',
      lastRefreshedAt: 't0',
      providerId: GITHUB_PUBLISHER_PROVIDER_ID,
      providerUsername: 'octocat',
      scopes,
      ...connOverrides,
    },
    ...(healthError !== undefined ? { healthError } : {}),
    ...(healthy !== undefined ? { healthy } : {}),
    success: true,
    ...(supportsIsolatedPublisher ? { supportsIsolatedPublisher: true } : {}),
    ...(supportsScopedAuth ? { supportsScopedAuth: true } : {}),
  };
};

const disconnectedStatus = (supportsIsolatedPublisher = true, supportsScopedAuth = true) => ({
  connected: false,
  connection: null,
  success: true,
  ...(supportsIsolatedPublisher ? { supportsIsolatedPublisher: true } : {}),
  ...(supportsScopedAuth ? { supportsScopedAuth: true } : {}),
});

const authOk = (scopes = PUBLIC_SCOPES, authorizationId = 'auth-next-1111111111111111') => ({
  authorization_id: authorizationId,
  authorize_url: 'https://market.lobehub.com/api/connect/github-publisher/start?code=xyz',
  provider: GITHUB_PUBLISHER_PROVIDER_ID,
  scopes,
});

describe('lh market github commands', () => {
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let consoleErrSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  const stdoutText = () => consoleSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
  const stderrText = () => consoleErrSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');

  beforeEach(() => {
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as any);
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    consoleErrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    errorSpy = vi.spyOn(log, 'error').mockImplementation(() => {});

    mockGetPersonalTrpcClient.mockReset();
    mockGetPersonalTrpcClient.mockResolvedValue(mockPersonalClient);
    mockOpenBrowser.mockReset();
    mockOpenBrowser.mockResolvedValue(true);
    mockConfirm.mockReset();
    mockConfirm.mockResolvedValue(true);

    mockPersonalClient.market.mcp.authorizeGithub.mutate.mockReset();
    mockPersonalClient.market.mcp.getGithubStatus.query.mockReset();
    mockPersonalClient.market.mcp.revokeGithub.mutate.mockReset();
    mockPersonalClient.market.mcp.revokeGithubPublisher.mutate.mockReset();
    mockPersonalClient.market.mcp.authorizeGithub.mutate.mockResolvedValue(authOk());
    mockPersonalClient.market.mcp.revokeGithub.mutate.mockResolvedValue({ success: true });
    mockPersonalClient.market.mcp.revokeGithubPublisher.mutate.mockResolvedValue({ success: true });
  });

  afterEach(() => {
    exitSpy.mockRestore();
    consoleSpy.mockRestore();
    consoleErrSpy.mockRestore();
    errorSpy.mockRestore();
  });

  function createProgram() {
    const program = new Command();
    program.exitOverride();
    const market = program.command('market');
    registerMarketGithubCommand(market, {
      pollIntervalMs: 1,
      sleep: async () => {},
    });
    return program;
  }

  const run = (...args: string[]) =>
    createProgram().parseAsync(['node', 'test', 'market', ...args]);

  it('normalizes comma- and whitespace-separated scopes without duplicates', () => {
    expect(normalizeGithubScopes(['gist,read:org,read:user', 'read:user user:email', ''])).toEqual([
      'gist',
      'read:org',
      'read:user',
      'user:email',
    ]);
    expect(normalizeGithubScopes('read:org,read:user')).toEqual(['read:org', 'read:user']);
    expect(normalizeGithubScopes(null)).toEqual([]);
  });

  it('refuses connect, status, and disconnect (even with --yes) on an older server lacking supportsIsolatedPublisher', async () => {
    mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValueOnce(
      disconnectedStatus(false, true),
    );
    await expect(run('github', 'connect')).rejects.toThrow('exit:1');
    expect(mockPersonalClient.market.mcp.authorizeGithub.mutate).not.toHaveBeenCalled();
    expect(mockOpenBrowser).not.toHaveBeenCalled();

    mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValueOnce(
      connectedStatus(PUBLIC_SCOPES, { supportsIsolatedPublisher: false }),
    );
    await expect(run('github', 'status')).rejects.toThrow('exit:1');

    mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValueOnce(
      connectedStatus(PUBLIC_SCOPES, { supportsIsolatedPublisher: false }),
    );
    await expect(run('github', 'disconnect', '--yes')).rejects.toThrow('exit:1');
    expect(mockPersonalClient.market.mcp.revokeGithub.mutate).not.toHaveBeenCalled();
    expect(mockPersonalClient.market.mcp.revokeGithubPublisher.mutate).not.toHaveBeenCalled();
  });

  it('opens browser with public-only scopes by default and polls until matching authorization_id completes', async () => {
    mockPersonalClient.market.mcp.getGithubStatus.query
      .mockResolvedValueOnce(disconnectedStatus())
      .mockResolvedValueOnce(disconnectedStatus())
      .mockResolvedValueOnce(
        connectedStatus(PUBLIC_SCOPES, { lastAuthorizationId: 'auth-next-1111111111111111' }),
      );

    await run('github', 'connect');

    expect(mockGetPersonalTrpcClient).toHaveBeenCalledTimes(1);
    expect(mockPersonalClient.market.mcp.getGithubStatus.query).toHaveBeenNthCalledWith(1);
    expect(mockPersonalClient.market.mcp.authorizeGithub.mutate).toHaveBeenCalledWith({
      includePrivateRepos: false,
    });
    expect(mockOpenBrowser).toHaveBeenCalledWith(
      'https://market.lobehub.com/api/connect/github-publisher/start?code=xyz',
    );
    expect(mockPersonalClient.market.mcp.getGithubStatus.query).toHaveBeenCalledTimes(3);
    expect(stdoutText()).toContain('GitHub publisher connected as');
    expect(stdoutText()).toContain('octocat');
  });

  it('passes includePrivateRepos: true only with --private-repos', async () => {
    mockPersonalClient.market.mcp.authorizeGithub.mutate.mockResolvedValueOnce(
      authOk(PRIVATE_SCOPES, 'auth-priv-1111111111111111'),
    );
    mockPersonalClient.market.mcp.getGithubStatus.query
      .mockResolvedValueOnce(disconnectedStatus())
      .mockResolvedValueOnce(
        connectedStatus(PRIVATE_SCOPES, { lastAuthorizationId: 'auth-priv-1111111111111111' }),
      );

    await run('github', 'connect', '--private-repos');

    expect(mockPersonalClient.market.mcp.authorizeGithub.mutate).toHaveBeenCalledWith({
      includePrivateRepos: true,
    });
  });

  it('keeps a healthy covering connection and prints --force switch hint, including comma-joined legacy scopes', async () => {
    mockPersonalClient.market.mcp.getGithubStatus.query
      .mockResolvedValueOnce(connectedStatus(['read:org,read:user,user:email']))
      .mockResolvedValueOnce(connectedStatus(['read:org,read:user,user:email'], { healthy: true }));

    await run('github', 'connect');

    expect(mockPersonalClient.market.mcp.getGithubStatus.query).toHaveBeenNthCalledWith(1);
    expect(mockPersonalClient.market.mcp.getGithubStatus.query).toHaveBeenNthCalledWith(2, {
      checkHealth: true,
    });
    expect(mockPersonalClient.market.mcp.authorizeGithub.mutate).not.toHaveBeenCalled();
    expect(mockOpenBrowser).not.toHaveBeenCalled();
    expect(stdoutText()).toContain('already connected as');
    expect(stdoutText()).toContain('octocat');
    expect(stdoutText()).toContain('lh market github connect --force');
  });

  it('treats implied scopes (user, admin:org) as covering public publish scopes', async () => {
    mockPersonalClient.market.mcp.getGithubStatus.query
      .mockResolvedValueOnce(connectedStatus(['user', 'admin:org']))
      .mockResolvedValueOnce(connectedStatus(['user', 'admin:org'], { healthy: true }));

    await run('github', 'connect');

    expect(mockPersonalClient.market.mcp.authorizeGithub.mutate).not.toHaveBeenCalled();
  });

  it('reconnects when a covering connection is revoked (TOKEN_INVALID)', async () => {
    mockPersonalClient.market.mcp.getGithubStatus.query
      .mockResolvedValueOnce(connectedStatus(PUBLIC_SCOPES))
      .mockResolvedValueOnce(
        connectedStatus(PUBLIC_SCOPES, { healthError: 'TOKEN_INVALID', healthy: false }),
      )
      .mockResolvedValueOnce(
        connectedStatus(PUBLIC_SCOPES, { lastAuthorizationId: 'auth-next-1111111111111111' }),
      );

    await run('github', 'connect');

    expect(mockConfirm).not.toHaveBeenCalled();
    expect(stdoutText()).toContain('no longer valid (TOKEN_INVALID)');
  });

  it('refuses to overwrite a covering connection on transient HEALTH_CHECK_FAILED', async () => {
    mockPersonalClient.market.mcp.getGithubStatus.query
      .mockResolvedValueOnce(connectedStatus(PUBLIC_SCOPES))
      .mockResolvedValueOnce(
        connectedStatus(PUBLIC_SCOPES, { healthError: 'HEALTH_CHECK_FAILED', healthy: false }),
      );

    await expect(run('github', 'connect')).rejects.toThrow('exit:1');

    expect(mockPersonalClient.market.mcp.authorizeGithub.mutate).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('temporary check error'));
  });

  it('skips checkHealth on --force and ignores token refresh or concurrent authorization markers', async () => {
    mockPersonalClient.market.mcp.getGithubStatus.query
      .mockResolvedValueOnce(
        connectedStatus(PUBLIC_SCOPES, {
          lastAuthorizationId: 'auth-prev-0000000000000000',
          lastRefreshedAt: 't0',
        }),
      )
      .mockResolvedValueOnce(
        connectedStatus(PUBLIC_SCOPES, {
          lastAuthorizationId: 'auth-prev-0000000000000000',
          lastRefreshedAt: 't1-refreshed',
        }),
      )
      .mockResolvedValueOnce(
        connectedStatus(PUBLIC_SCOPES, {
          lastAuthorizationId: 'auth-other-999999999999999',
          lastRefreshedAt: 't2',
        }),
      )
      .mockResolvedValueOnce(
        connectedStatus(PUBLIC_SCOPES, {
          lastAuthorizationId: 'auth-next-1111111111111111',
          lastRefreshedAt: 't3',
          providerUsername: 'bob',
        }),
      );

    await run('github', 'connect', '--force');

    for (const call of mockPersonalClient.market.mcp.getGithubStatus.query.mock.calls) {
      expect(call).toEqual([]);
    }
    expect(mockPersonalClient.market.mcp.getGithubStatus.query).toHaveBeenCalledTimes(4);
    expect(stdoutText()).toContain('bob');
  });

  it('refuses before printing or opening URL when authorizeGithub omits or mismatches contract', async () => {
    for (const badAuth of [
      { authorize_url: 'https://market.lobehub.com/old' },
      { ...authOk(), provider: 'github' },
      { ...authOk(), authorization_id: '' },
      { ...authOk(), scopes: ['repo', 'gist', 'workflow'] },
    ]) {
      consoleSpy.mockClear();
      consoleErrSpy.mockClear();
      mockOpenBrowser.mockClear();
      mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValueOnce(
        disconnectedStatus(),
      );
      mockPersonalClient.market.mcp.authorizeGithub.mutate.mockResolvedValueOnce(badAuth);

      await expect(run('github', 'connect')).rejects.toThrow('exit:1');
      expect(mockOpenBrowser).not.toHaveBeenCalled();
      expect(stdoutText()).not.toContain('https://market.lobehub.com/');
      expect(stderrText()).not.toContain('https://market.lobehub.com/');
    }
  });

  it('fails when matching authorization_id completes with missing or unexpected extra scopes', async () => {
    mockPersonalClient.market.mcp.authorizeGithub.mutate.mockResolvedValueOnce(
      authOk(PRIVATE_SCOPES, 'auth-priv-1111111111111111'),
    );
    mockPersonalClient.market.mcp.getGithubStatus.query
      .mockResolvedValueOnce(disconnectedStatus())
      .mockResolvedValueOnce(
        connectedStatus(PUBLIC_SCOPES, { lastAuthorizationId: 'auth-priv-1111111111111111' }),
      );

    await expect(run('github', 'connect', '--private-repos')).rejects.toThrow('exit:1');
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('missing: repo'));

    errorSpy.mockClear();
    mockPersonalClient.market.mcp.authorizeGithub.mutate.mockResolvedValueOnce(
      authOk(PUBLIC_SCOPES, 'auth-pub-2222222222222222'),
    );
    mockPersonalClient.market.mcp.getGithubStatus.query
      .mockResolvedValueOnce(disconnectedStatus())
      .mockResolvedValueOnce(
        connectedStatus([...PUBLIC_SCOPES, 'repo'], {
          lastAuthorizationId: 'auth-pub-2222222222222222',
        }),
      );

    await expect(run('github', 'connect')).rejects.toThrow('exit:1');
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('unexpected: repo'));
  });

  it('shows account and scope delta before confirming downgrade or private-repo upgrade', async () => {
    mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValueOnce(
      connectedStatus(PRIVATE_SCOPES),
    );
    mockConfirm.mockResolvedValueOnce(false);

    await run('github', 'connect', '--force');
    expect(mockConfirm).toHaveBeenCalledTimes(1);
    expect(stdoutText()).toContain('octocat');
    expect(stdoutText()).toContain('drops: repo');
    expect(mockPersonalClient.market.mcp.authorizeGithub.mutate).not.toHaveBeenCalled();

    consoleSpy.mockClear();
    mockConfirm.mockResolvedValueOnce(false);
    mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValueOnce(
      connectedStatus(PUBLIC_SCOPES),
    );

    await run('github', 'connect', '--private-repos');
    expect(stdoutText()).toContain('adds: repo');
    expect(stdoutText()).toContain('read/write access');
    expect(mockPersonalClient.market.mcp.authorizeGithub.mutate).not.toHaveBeenCalled();
  });

  it('respects --no-open, strips internal metadata, and keeps stdout pure JSON in --json mode', async () => {
    const publicConnected = connectedStatus(PUBLIC_SCOPES, {
      lastAuthorizationId: 'auth-next-1111111111111111',
      supportsIsolatedPublisher: false,
      supportsScopedAuth: false,
    });
    mockPersonalClient.market.mcp.getGithubStatus.query
      .mockResolvedValueOnce(disconnectedStatus())
      .mockResolvedValueOnce({
        ...publicConnected,
        supportsIsolatedPublisher: true,
        supportsScopedAuth: true,
      });

    await run('github', 'connect', '--no-open', '--json');

    expect(mockOpenBrowser).not.toHaveBeenCalled();
    expect(stderrText()).toContain(
      'https://market.lobehub.com/api/connect/github-publisher/start?code=xyz',
    );
    expect(consoleSpy).toHaveBeenCalledExactlyOnceWith(JSON.stringify(publicConnected, null, 2));
  });

  it('reports isolated publisher status with scopes and strips metadata in JSON mode', async () => {
    mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValueOnce(disconnectedStatus());
    await run('github', 'status');
    expect(stdoutText()).toContain('lh market github connect');

    consoleSpy.mockClear();
    mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValueOnce(
      connectedStatus(['read:org,read:user', 'user:email']),
    );
    await run('github', 'status');
    expect(stdoutText()).toContain('octocat');
    expect(stdoutText()).toContain('isolated from Skills');
    expect(stdoutText()).toContain('Scopes: read:org, read:user, user:email');

    consoleSpy.mockClear();
    mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValueOnce({
      connected: true,
      supportsIsolatedPublisher: true,
      supportsScopedAuth: true,
      username: 'octocat',
    });
    await run('github', 'status', '--json');
    expect(consoleSpy).toHaveBeenCalledWith(
      JSON.stringify({ connected: true, username: 'octocat' }, null, 2),
    );
  });

  it('disconnects via publisher-only revokeGithubPublisher and fails cleanly if mixed-version server lacks it', async () => {
    mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValueOnce(disconnectedStatus());
    await run('github', 'disconnect');
    expect(mockPersonalClient.market.mcp.revokeGithubPublisher.mutate).not.toHaveBeenCalled();
    expect(stdoutText()).toContain('No GitHub publisher connection is linked');

    mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValueOnce(
      connectedStatus(PUBLIC_SCOPES),
    );
    await run('github', 'disconnect');
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(mockPersonalClient.market.mcp.revokeGithubPublisher.mutate).toHaveBeenCalledTimes(1);
    expect(mockPersonalClient.market.mcp.revokeGithub.mutate).not.toHaveBeenCalled();

    mockPersonalClient.market.mcp.revokeGithubPublisher.mutate.mockClear();
    mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValueOnce(
      connectedStatus(PRIVATE_SCOPES),
    );
    mockConfirm.mockResolvedValueOnce(false);
    await run('github', 'disconnect');
    expect(mockConfirm).toHaveBeenCalledWith(expect.stringContaining('repo'));
    expect(mockPersonalClient.market.mcp.revokeGithubPublisher.mutate).not.toHaveBeenCalled();

    mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValueOnce(
      connectedStatus(PRIVATE_SCOPES),
    );
    await run('github', 'disconnect', '--yes');
    expect(mockPersonalClient.market.mcp.revokeGithubPublisher.mutate).toHaveBeenCalledTimes(1);

    // Rolling-deploy hop to an older server lacking revokeGithubPublisher
    mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValueOnce(
      connectedStatus(PUBLIC_SCOPES),
    );
    mockPersonalClient.market.mcp.revokeGithubPublisher.mutate.mockRejectedValueOnce(
      Object.assign(new Error('No procedure found on path "market.mcp.revokeGithubPublisher"'), {
        data: { code: 'NOT_FOUND' },
      }),
    );
    await expect(run('github', 'disconnect')).rejects.toThrow('exit:1');
    expect(mockPersonalClient.market.mcp.revokeGithub.mutate).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('does not support isolated GitHub publisher connections'),
    );
  });
});
