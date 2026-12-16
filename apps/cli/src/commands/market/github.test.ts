import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../../utils/logger';
import { registerMarketGithubCommand } from './github';

const { mockPersonalClient, mockGetPersonalTrpcClient, mockOpenBrowser } = vi.hoisted(() => ({
  mockGetPersonalTrpcClient: vi.fn(),
  mockOpenBrowser: vi.fn(),
  mockPersonalClient: {
    market: {
      mcp: {
        authorizeGithub: { mutate: vi.fn() },
        getGithubStatus: { query: vi.fn() },
        revokeGithub: { mutate: vi.fn() },
      },
    },
  },
}));

vi.mock('../../api/client', () => ({ getPersonalTrpcClient: mockGetPersonalTrpcClient }));
vi.mock('../login', () => ({ openBrowser: mockOpenBrowser }));

describe('lh market github commands', () => {
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let consoleErrSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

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

    mockPersonalClient.market.mcp.authorizeGithub.mutate.mockReset();
    mockPersonalClient.market.mcp.getGithubStatus.query.mockReset();
    mockPersonalClient.market.mcp.revokeGithub.mutate.mockReset();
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

  it('opens browser and polls until GitHub is connected', async () => {
    mockPersonalClient.market.mcp.authorizeGithub.mutate.mockResolvedValue({
      authorize_url: 'https://market.lobehub.com/api/connect/github/start?code=xyz',
    });
    mockPersonalClient.market.mcp.getGithubStatus.query
      .mockResolvedValueOnce({ connected: false })
      .mockResolvedValueOnce({ connected: true, username: 'octocat' });

    await run('github', 'connect');

    expect(mockGetPersonalTrpcClient).toHaveBeenCalledTimes(1);
    expect(mockOpenBrowser).toHaveBeenCalledWith(
      'https://market.lobehub.com/api/connect/github/start?code=xyz',
    );
    expect(mockPersonalClient.market.mcp.getGithubStatus.query).toHaveBeenCalledTimes(2);
    const output = consoleSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
    expect(output).toContain('GitHub connected as');
    expect(output).toContain('octocat');
  });

  it('respects --no-open and keeps stdout pure JSON in --json mode', async () => {
    const connected = { connected: true, username: 'octocat' };
    mockPersonalClient.market.mcp.authorizeGithub.mutate.mockResolvedValue({
      authorize_url: 'https://market.lobehub.com/api/connect/github/start?code=xyz',
    });
    mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValueOnce(connected);

    await run('github', 'connect', '--no-open', '--json');

    expect(mockOpenBrowser).not.toHaveBeenCalled();
    expect(consoleErrSpy).toHaveBeenCalledWith(
      expect.stringContaining('https://market.lobehub.com/api/connect/github/start?code=xyz'),
    );
    expect(consoleSpy).toHaveBeenCalledExactlyOnceWith(JSON.stringify(connected, null, 2));
  });

  it('reports GitHub connection status in text and JSON modes', async () => {
    mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValueOnce({
      connected: false,
    });
    await run('github', 'status');
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('lh market github connect'));

    consoleSpy.mockClear();
    mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValueOnce({
      connected: true,
      connection: {
        createdAt: '2026-12-15T00:00:00Z',
        providerId: 'github',
        providerName: 'Octo Cat',
        providerUsername: 'octocat',
        scopes: ['read:user'],
      },
      success: true,
    });
    await run('github', 'status');
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('octocat'));

    consoleSpy.mockClear();
    const status = { connected: true, username: 'octocat' };
    mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValueOnce(status);
    await run('github', 'status', '--json');
    expect(consoleSpy).toHaveBeenCalledWith(JSON.stringify(status, null, 2));
  });

  it('disconnects GitHub via personal-scoped tRPC client', async () => {
    mockPersonalClient.market.mcp.revokeGithub.mutate.mockResolvedValue({ success: true });

    await run('github', 'disconnect');

    expect(mockPersonalClient.market.mcp.revokeGithub.mutate).toHaveBeenCalledTimes(1);
    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('GitHub disconnected'));
  });
});
