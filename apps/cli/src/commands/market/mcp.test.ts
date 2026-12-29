import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as FormatUtils from '../../utils/format';
import { log } from '../../utils/logger';
import { registerMarketCommand } from './index';

const { mockPersonalClient } = vi.hoisted(() => ({
  mockPersonalClient: {
    market: {
      mcp: {
        authorizeGithub: { mutate: vi.fn() },
        claimPlugin: { mutate: vi.fn() },
        deletePlugin: { mutate: vi.fn() },
        getGithubStatus: { query: vi.fn() },
        listOwnPlugins: { query: vi.fn() },
        refreshPlugin: { mutate: vi.fn() },
        revokeGithub: { mutate: vi.fn() },
        updatePluginStatus: { mutate: vi.fn() },
      },
    },
  },
}));

const { getPersonalTrpcClient: mockGetPersonalTrpcClient, mockConfirm } = vi.hoisted(() => ({
  getPersonalTrpcClient: vi.fn(),
  mockConfirm: vi.fn(),
}));

vi.mock('../../api/client', () => ({ getPersonalTrpcClient: mockGetPersonalTrpcClient }));
vi.mock('../../utils/format', async (importOriginal) => {
  const actual = await importOriginal<typeof FormatUtils>();
  return { ...actual, confirm: mockConfirm };
});

describe('lh market mcp owner management commands', () => {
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
    mockConfirm.mockReset();

    for (const method of Object.values(mockPersonalClient.market.mcp)) {
      for (const fn of Object.values(method)) {
        (fn as ReturnType<typeof vi.fn>).mockReset();
      }
    }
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
    registerMarketCommand(program);
    return program;
  }

  const run = (...args: string[]) => createProgram().parseAsync(['node', 'test', ...args]);

  describe('list (alias mine)', () => {
    const ownedResponse = {
      data: [
        {
          identifier: 'joshuayoes-ios-simulator-mcp',
          isClaimed: true,
          latestVersion: '1.4.0',
          name: 'iOS Simulator MCP',
          status: 'published',
        },
        {
          identifier: 'acme-internal-mcp',
          isClaimed: false,
          latestVersion: null,
          name: null,
          status: 'unpublished',
        },
      ],
    };

    it('renders owned MCP plugins table using personal-scoped tRPC client', async () => {
      mockPersonalClient.market.mcp.listOwnPlugins.query.mockResolvedValue(ownedResponse);

      await run('market', 'mcp', 'list');

      expect(mockGetPersonalTrpcClient).toHaveBeenCalledTimes(1);
      const rendered = consoleSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
      expect(rendered).toContain('IDENTIFIER');
      expect(rendered).toContain('joshuayoes-ios-simulator-mcp');
      expect(rendered).toContain('1.4.0');
      expect(rendered).toContain('2 plugin(s)');
    });

    it('supports legacy --output json envelope and --json field projection', async () => {
      mockPersonalClient.market.mcp.listOwnPlugins.query.mockResolvedValue({
        ...ownedResponse,
        supportsPublishing: true,
      });

      await run('market', 'mcp', 'mine', '--output', 'json');
      expect(consoleSpy).toHaveBeenLastCalledWith(JSON.stringify(ownedResponse, null, 2));

      consoleSpy.mockClear();
      await run('market', 'mcp', 'list', '--json', 'identifier,status');
      expect(consoleSpy).toHaveBeenLastCalledWith(
        JSON.stringify(
          [
            { identifier: 'joshuayoes-ios-simulator-mcp', status: 'published' },
            { identifier: 'acme-internal-mcp', status: 'unpublished' },
          ],
          null,
          2,
        ),
      );
    });

    it('prints claim guidance when no plugins are owned', async () => {
      mockPersonalClient.market.mcp.listOwnPlugins.query.mockResolvedValue({ data: [] });

      await run('market', 'mcp', 'list');

      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('lh market mcp claim'));
    });

    it('renders bound repository and failed enrichment diagnostic while keeping JSON output verbatim', async () => {
      const payload = {
        data: [
          {
            enrichment: {
              error: 'GitHub repository not found (404)',
              reason: 'not_found',
              status: 'failed',
              updatedAt: '2026-12-16T00:00:00Z',
            },
            hasReadme: false,
            identifier: 'acme-mcp',
            isClaimed: true,
            latestVersion: '1.0.0',
            license: null,
            metadataRefresh: {
              error: 'GitHub README API rate limit exceeded (429)',
              reason: 'rate_limited',
              status: 'failed',
              updatedAt: '2026-12-16T01:00:00Z',
            },
            name: 'Acme',
            repositoryUrl: 'https://github.com/acme/mcp',
            status: 'published',
          },
        ],
      };
      mockPersonalClient.market.mcp.listOwnPlugins.query.mockResolvedValue(payload);

      await run('market', 'mcp', 'list');
      const rendered = consoleSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
      expect(rendered).toContain('REPOSITORY');
      expect(rendered).toContain('acme/mcp');
      expect(rendered).toContain('enrichment failed (not_found)');
      expect(rendered).toContain('GitHub repository not found (404)');
      expect(rendered).toContain('refresh failed (rate_limited)');

      consoleSpy.mockClear();
      await run('market', 'mcp', 'list', '--output', 'json');
      expect(consoleSpy).toHaveBeenLastCalledWith(JSON.stringify(payload, null, 2));
    });
  });

  describe('claim', () => {
    it('claims ownership with optional --repo URL', async () => {
      mockPersonalClient.market.mcp.claimPlugin.mutate.mockResolvedValue({ success: true });

      await run(
        'market',
        'mcp',
        'claim',
        'joshuayoes-ios-simulator-mcp',
        '--repo',
        'https://github.com/joshuayoes/ios-simulator-mcp',
      );

      expect(mockPersonalClient.market.mcp.claimPlugin.mutate).toHaveBeenCalledWith({
        identifier: 'joshuayoes-ios-simulator-mcp',
        repositoryUrl: 'https://github.com/joshuayoes/ios-simulator-mcp',
      });
      const output = consoleSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
      expect(output).toContain('Claimed ownership of MCP plugin');
      expect(output).toContain('https://github.com/joshuayoes/ios-simulator-mcp');
    });

    it('rejects non-http --repo URLs before hitting the server', async () => {
      await expect(
        run('market', 'mcp', 'claim', 'ios-sim', '--repo', 'file:///etc/passwd'),
      ).rejects.toThrow('exit:1');

      expect(mockPersonalClient.market.mcp.claimPlugin.mutate).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Expected an http or https URL'),
      );
    });

    it('prints GitHub connect guidance when claim fails', async () => {
      mockPersonalClient.market.mcp.claimPlugin.mutate.mockRejectedValue(
        new Error('GitHub account not connected'),
      );

      await expect(run('market', 'mcp', 'claim', 'ios-sim')).rejects.toThrow('exit:1');

      expect(errorSpy).toHaveBeenCalledWith('Claim failed: GitHub account not connected');
      expect(consoleErrSpy).toHaveBeenCalledWith(
        expect.stringContaining('lh market github connect'),
      );
      expect(consoleErrSpy).toHaveBeenCalledWith(
        expect.stringContaining('lh market github connect --private-repos'),
      );
    });
  });

  describe('unpublish & republish', () => {
    it('delists an owned plugin with unpublish', async () => {
      const response = { identifier: 'ios-sim', status: 'unpublished', success: true };
      mockPersonalClient.market.mcp.updatePluginStatus.mutate.mockResolvedValue(response);

      await run('market', 'mcp', 'unpublish', 'ios-sim');

      expect(mockPersonalClient.market.mcp.updatePluginStatus.mutate).toHaveBeenCalledWith({
        identifier: 'ios-sim',
        status: 'unpublished',
      });
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('delisted (unpublished)'));
    });

    it('re-lists an unpublished plugin with republish and supports --json', async () => {
      const response = { identifier: 'ios-sim', status: 'published', success: true };
      mockPersonalClient.market.mcp.updatePluginStatus.mutate.mockResolvedValue(response);

      await run('market', 'mcp', 'republish', 'ios-sim', '--json');

      expect(mockPersonalClient.market.mcp.updatePluginStatus.mutate).toHaveBeenCalledWith({
        identifier: 'ios-sim',
        status: 'published',
      });
      expect(consoleSpy).toHaveBeenCalledWith(JSON.stringify(response, null, 2));
    });
  });

  describe('refresh', () => {
    it('refreshes README and metadata for an owned plugin (text and --json)', async () => {
      const response = {
        hasReadme: true,
        identifier: 'ios-sim',
        license: 'MIT',
        repositoryUrl: 'https://github.com/acme/ios-sim',
        stars: 42,
        status: 'succeeded',
        updated: true,
        version: '1.4.0',
      };
      mockPersonalClient.market.mcp.refreshPlugin.mutate.mockResolvedValue(response);

      await run('market', 'mcp', 'refresh', 'ios-sim');
      expect(mockPersonalClient.market.mcp.refreshPlugin.mutate).toHaveBeenCalledWith({
        identifier: 'ios-sim',
      });
      const out = consoleSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
      expect(out).toContain('Refreshed');
      expect(out).toContain('ios-sim@1.4.0');
      expect(out).toContain('license: MIT');
      expect(out).toContain('https://github.com/acme/ios-sim');

      consoleSpy.mockClear();
      await run('market', 'mcp', 'refresh', 'ios-sim', '--json');
      expect(consoleSpy).toHaveBeenLastCalledWith(JSON.stringify(response, null, 2));
    });

    it('reports retained README honestly when repository has no README', async () => {
      mockPersonalClient.market.mcp.refreshPlugin.mutate.mockResolvedValue({
        hasReadme: true,
        identifier: 'ios-sim',
        license: null,
        licenseStatus: 'not_found',
        readmeStatus: 'not_found',
        repositoryUrl: 'https://github.com/acme/ios-sim',
        stars: 43,
        status: 'succeeded',
        updated: true,
        version: '1.4.0',
      });

      await run('market', 'mcp', 'refresh', 'ios-sim');
      const out = consoleSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
      expect(out).toContain('no README found in repository (kept existing)');
      expect(out).not.toContain('README present');
    });
  });

  describe('delete', () => {
    it('prompts for confirmation and aborts when declined', async () => {
      mockConfirm.mockResolvedValue(false);

      await run('market', 'mcp', 'delete', 'ios-sim');

      expect(mockConfirm).toHaveBeenCalledTimes(1);
      expect(mockPersonalClient.market.mcp.deletePlugin.mutate).not.toHaveBeenCalled();
      expect(consoleSpy).toHaveBeenCalledWith('Cancelled.');
    });

    it('deletes immediately when --yes is passed', async () => {
      mockPersonalClient.market.mcp.deletePlugin.mutate.mockResolvedValue({ success: true });

      await run('market', 'mcp', 'delete', 'ios-sim', '--yes', '--output', 'json');

      expect(mockConfirm).not.toHaveBeenCalled();
      expect(mockPersonalClient.market.mcp.deletePlugin.mutate).toHaveBeenCalledWith({
        identifier: 'ios-sim',
      });
      expect(consoleSpy).toHaveBeenCalledWith(JSON.stringify({ success: true }, null, 2));
    });
  });
});
