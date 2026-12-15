import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../../utils/logger';
import type { McpInspectionOptions, McpInspectionResult } from './introspect';
import { MANIFEST_FILENAME } from './manifest';
import { registerMarketMcpCommand } from './mcp';

const { mockPersonalClient, mockGetPersonalTrpcClient } = vi.hoisted(() => ({
  mockGetPersonalTrpcClient: vi.fn(),
  mockPersonalClient: {
    market: {
      mcp: {
        claimPlugin: { mutate: vi.fn() },
        deletePlugin: { mutate: vi.fn() },
        getGithubStatus: { query: vi.fn() },
        listOwnPlugins: { query: vi.fn() },
        publishPlugin: { mutate: vi.fn() },
        publishPluginVersion: { mutate: vi.fn() },
        updatePluginStatus: { mutate: vi.fn() },
      },
    },
  },
}));

vi.mock('../../api/client', () => ({ getPersonalTrpcClient: mockGetPersonalTrpcClient }));

describe('lh market mcp init & unified publish', () => {
  const tempDirs: string[] = [];
  let mockInspectServer: ReturnType<
    typeof vi.fn<(options: McpInspectionOptions) => Promise<McpInspectionResult>>
  >;
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let consoleErrSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  const makeTempDir = async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'lh-market-publish-'));
    tempDirs.push(dir);
    return dir;
  };

  beforeEach(() => {
    mockInspectServer = vi.fn();
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as any);
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    consoleErrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    errorSpy = vi.spyOn(log, 'error').mockImplementation(() => {});

    mockGetPersonalTrpcClient.mockReset();
    mockGetPersonalTrpcClient.mockResolvedValue(mockPersonalClient);
    for (const method of Object.values(mockPersonalClient.market.mcp)) {
      for (const fn of Object.values(method)) {
        (fn as ReturnType<typeof vi.fn>).mockReset();
      }
    }
  });

  afterEach(async () => {
    exitSpy.mockRestore();
    consoleSpy.mockRestore();
    consoleErrSpy.mockRestore();
    errorSpy.mockRestore();
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { force: true, recursive: true })));
  });

  function createProgram() {
    const program = new Command();
    program.exitOverride();
    const market = program.command('market');
    registerMarketMcpCommand(market, {
      inspectServer: mockInspectServer,
      pollIntervalMs: 1,
      sleep: async () => {},
    });
    return program;
  }

  const run = (...args: string[]) =>
    createProgram().parseAsync(['node', 'test', 'market', ...args]);

  describe('init', () => {
    it('generates manifest from pyproject.toml + stdio with --env without saving secrets', async () => {
      const dir = await makeTempDir();
      await writeFile(
        path.join(dir, 'pyproject.toml'),
        `[project]\nname = "loom-mcp"\nversion = "1.2.0"\ndescription = "Python MCP server for Loom"\n\n[project.urls]\nRepository = "https://github.com/acme/loom-mcp"\n`,
      );
      mockInspectServer.mockResolvedValue({
        prompts: [],
        resources: [],
        serverInfo: { name: 'loom', title: 'Loom MCP', version: '1.2.0' },
        tools: [{ description: 'Query data', name: 'run_query' }],
      });

      await run(
        'mcp',
        'init',
        '--dir',
        dir,
        '--stdio',
        'uvx loom-mcp',
        '--env',
        'API_KEY=top-secret',
        '--category',
        'developer',
      );

      expect(mockInspectServer).toHaveBeenCalledWith(
        expect.objectContaining({
          directory: dir,
          env: { API_KEY: 'top-secret' },
          stdio: 'uvx loom-mcp',
        }),
      );

      const written = JSON.parse(await readFile(path.join(dir, MANIFEST_FILENAME), 'utf8'));
      expect(written).toMatchObject({
        category: 'developer',
        description: 'Python MCP server for Loom',
        identifier: 'acme-loom-mcp',
        name: 'Loom MCP',
        tools: [{ description: 'Query data', name: 'run_query' }],
        version: '1.2.0',
      });
      expect(JSON.stringify(written)).not.toContain('top-secret');
    });

    it('inspects localhost --url without leaking localhost into cloudEndpoint', async () => {
      const dir = await makeTempDir();
      await writeFile(
        path.join(dir, 'package.json'),
        JSON.stringify({
          description: 'Self-hosted Docker MCP server',
          name: '@acme/self-hosted',
          repository: 'https://github.com/acme/self-hosted',
          version: '1.0.0',
        }),
      );
      mockInspectServer.mockResolvedValue({
        prompts: [],
        resources: [],
        tools: [{ name: 'ping' }],
      });

      await run('mcp', 'init', '--dir', dir, '--url', 'http://localhost:7777/mcp');

      const written = JSON.parse(await readFile(path.join(dir, MANIFEST_FILENAME), 'utf8'));
      expect(written.cloudEndpoint).toBeUndefined();
      expect(written.tools).toEqual([{ name: 'ping' }]);
      const output = consoleSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
      expect(output).toContain('Skipped writing local/private URL');
    });

    it('handles OAuth 401 on public remote --url gracefully and saves cloudEndpoint', async () => {
      const dir = await makeTempDir();
      await writeFile(
        path.join(dir, 'package.json'),
        JSON.stringify({
          description: 'Hosted OAuth MCP server for cloud infrastructure',
          name: 'noderings-mcp',
          repository: 'https://github.com/noderings/mcp',
          version: '1.0.3',
        }),
      );
      mockInspectServer.mockResolvedValue({
        authBlocked: true,
        authErrorMessage: 'HTTP 401 Unauthorized',
        prompts: [],
        resources: [],
        tools: [],
      });

      await run('mcp', 'init', '--dir', dir, '--url', 'https://mcp.noderings.com/mcp');

      const written = JSON.parse(await readFile(path.join(dir, MANIFEST_FILENAME), 'utf8'));
      expect(written.cloudEndpoint).toBe('https://mcp.noderings.com/mcp');
      expect(written.identifier).toBe('noderings-mcp');
      const output = consoleSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
      expect(output).toContain('--header "Authorization: Bearer <token>"');
    });

    it('preserves hand-edited fields on --refresh and reports tool diff', async () => {
      const dir = await makeTempDir();
      await writeFile(
        path.join(dir, MANIFEST_FILENAME),
        JSON.stringify({
          category: 'productivity',
          description: 'My carefully edited description',
          identifier: 'acme-mcp',
          localizations: [{ description: '中文描述', locale: 'zh-CN', name: 'Acme' }],
          name: 'Acme Custom Name',
          prompts: [],
          resources: [],
          tags: ['curated'],
          tools: [{ name: 'old_tool' }],
          version: '1.0.0',
        }),
      );
      mockInspectServer.mockResolvedValue({
        prompts: [],
        resources: [],
        serverInfo: { name: 'acme', version: '1.1.0' },
        tools: [{ name: 'old_tool' }, { name: 'new_tool' }],
      });

      await run(
        'mcp',
        'init',
        '--dir',
        dir,
        '--refresh',
        '--url',
        'https://mcp.acme.dev/mcp',
        '--header',
        'Authorization: Bearer secret-token',
      );

      expect(mockInspectServer).toHaveBeenCalledWith(
        expect.objectContaining({
          headers: { Authorization: 'Bearer secret-token' },
          url: 'https://mcp.acme.dev/mcp',
        }),
      );

      const updated = JSON.parse(await readFile(path.join(dir, MANIFEST_FILENAME), 'utf8'));
      expect(updated.name).toBe('Acme Custom Name');
      expect(updated.category).toBe('productivity');
      expect(updated.description).toBe('My carefully edited description');
      expect(updated.localizations).toEqual([
        { description: '中文描述', locale: 'zh-CN', name: 'Acme' },
      ]);
      expect(updated.version).toBe('1.1.0');
      expect(updated.tools).toEqual([{ name: 'old_tool' }, { name: 'new_tool' }]);
      expect(JSON.stringify(updated)).not.toContain('secret-token');

      const output = consoleSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
      expect(output).toContain('1.0.0 →');
      expect(output).toContain('new_tool');
    });
  });

  describe('publish (unified first publish + version update)', () => {
    const validManifest = {
      category: 'developer',
      cloudEndpoint: 'https://mcp.acme.dev/mcp',
      description: 'Acme MCP server for cloud tooling',
      identifier: 'acme-mcp',
      name: 'Acme MCP',
      prompts: [],
      resources: [],
      tools: [{ name: 'search' }],
      version: '1.0.0',
    };

    it('auto-detects gitUrl and publishes a new plugin when not yet owned', async () => {
      const dir = await makeTempDir();
      await writeFile(path.join(dir, MANIFEST_FILENAME), JSON.stringify(validManifest));
      await writeFile(
        path.join(dir, 'package.json'),
        JSON.stringify({ repository: 'https://github.com/acme/mcp' }),
      );
      mockPersonalClient.market.mcp.listOwnPlugins.query.mockResolvedValue({ data: [] });
      mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValue({
        connected: true,
        username: 'octocat',
      });
      mockPersonalClient.market.mcp.publishPlugin.mutate.mockResolvedValue({
        action: 'created',
        identifier: 'acme-mcp',
        message: 'Publication created',
        parsedUrl: { fullName: 'acme/mcp', owner: 'acme', repo: 'mcp' },
        status: 'processing',
        success: true,
        version: '1.0.0',
        versionId: 101,
        workflowRunId: 'wfr_123',
      });

      await run('mcp', 'publish', '--dir', dir);

      expect(mockPersonalClient.market.mcp.publishPlugin.mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          gitUrl: 'https://github.com/acme/mcp',
          identifier: 'acme-mcp',
          version: '1.0.0',
        }),
      );
      expect(mockPersonalClient.market.mcp.publishPluginVersion.mutate).not.toHaveBeenCalled();

      const output = consoleSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
      expect(output).toContain('acme-mcp@1.0.0');
      expect(output).toContain('wfr_123');
      expect(output).toContain('https://lobehub.com/mcp/acme-mcp');
    });

    it('automatically routes to publishPluginVersion when caller already owns the plugin', async () => {
      const dir = await makeTempDir();
      await writeFile(
        path.join(dir, MANIFEST_FILENAME),
        JSON.stringify({ ...validManifest, version: '1.1.0' }),
      );
      mockPersonalClient.market.mcp.listOwnPlugins.query.mockResolvedValue({
        data: [{ identifier: 'acme-mcp', latestVersion: '1.0.0', status: 'published' }],
      });
      mockPersonalClient.market.mcp.publishPluginVersion.mutate.mockResolvedValue({
        action: 'created',
        identifier: 'acme-mcp',
        message: 'Successfully created acme-mcp@1.1.0',
        version: '1.1.0',
        versionId: 102,
      });

      await run('mcp', 'publish', '--dir', dir);

      expect(mockPersonalClient.market.mcp.getGithubStatus.query).not.toHaveBeenCalled();
      expect(mockPersonalClient.market.mcp.publishPlugin.mutate).not.toHaveBeenCalled();
      expect(mockPersonalClient.market.mcp.publishPluginVersion.mutate).toHaveBeenCalledWith({
        data: expect.not.objectContaining({ identifier: 'acme-mcp' }),
        identifier: 'acme-mcp',
      });
      const output = consoleSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
      expect(output).toContain('1.0.0 →');
      expect(output).toContain('1.1.0');
    });

    it('blocks localhost cloudEndpoint in local preflight before hitting Market', async () => {
      const dir = await makeTempDir();
      await writeFile(
        path.join(dir, MANIFEST_FILENAME),
        JSON.stringify({ ...validManifest, cloudEndpoint: 'http://127.0.0.1:7777/mcp' }),
      );
      mockPersonalClient.market.mcp.listOwnPlugins.query.mockResolvedValue({ data: [] });

      await expect(
        run('mcp', 'publish', 'https://github.com/acme/mcp', '--dir', dir),
      ).rejects.toThrow('exit:1');

      expect(mockPersonalClient.market.mcp.publishPlugin.mutate).not.toHaveBeenCalled();
      expect(consoleErrSpy).toHaveBeenCalledWith(
        expect.stringContaining('local or private network address'),
      );
    });

    it('fails fast before publishing when GitHub account is not connected', async () => {
      const dir = await makeTempDir();
      await writeFile(path.join(dir, MANIFEST_FILENAME), JSON.stringify(validManifest));
      mockPersonalClient.market.mcp.listOwnPlugins.query.mockResolvedValue({ data: [] });
      mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValue({ connected: false });

      await expect(
        run('mcp', 'publish', 'https://github.com/acme/mcp', '--dir', dir),
      ).rejects.toThrow('exit:1');

      expect(mockPersonalClient.market.mcp.publishPlugin.mutate).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('lh market github connect'));
    });

    it('runs full preflight in --dry-run JSON mode without mutating Market', async () => {
      const dir = await makeTempDir();
      await writeFile(path.join(dir, MANIFEST_FILENAME), JSON.stringify(validManifest));
      mockPersonalClient.market.mcp.listOwnPlugins.query.mockResolvedValue({ data: [] });
      mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValue({
        connected: true,
        username: 'octocat',
      });

      await run(
        'mcp',
        'publish',
        'https://github.com/acme/mcp',
        '--dir',
        dir,
        '--dry-run',
        '--json',
      );

      expect(mockPersonalClient.market.mcp.publishPlugin.mutate).not.toHaveBeenCalled();
      const jsonOutput = JSON.parse(String(consoleSpy.mock.calls.at(-1)?.[0]));
      expect(jsonOutput).toMatchObject({
        dryRun: true,
        githubUsername: 'octocat',
        gitUrl: 'https://github.com/acme/mcp',
        identifier: 'acme-mcp',
        mode: 'first',
      });
    });

    it('polls until status becomes published when --wait is set', async () => {
      const dir = await makeTempDir();
      await writeFile(path.join(dir, MANIFEST_FILENAME), JSON.stringify(validManifest));
      mockPersonalClient.market.mcp.listOwnPlugins.query
        .mockResolvedValueOnce({ data: [] })
        .mockResolvedValueOnce({
          data: [{ identifier: 'acme-mcp', latestVersion: '1.0.0', status: 'not_validated' }],
        })
        .mockResolvedValueOnce({
          data: [{ identifier: 'acme-mcp', latestVersion: '1.0.0', status: 'published' }],
        });
      mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValue({
        connected: true,
        username: 'octocat',
      });
      mockPersonalClient.market.mcp.publishPlugin.mutate.mockResolvedValue({
        action: 'created',
        identifier: 'acme-mcp',
        message: 'Publication created',
        parsedUrl: { fullName: 'acme/mcp', owner: 'acme', repo: 'mcp' },
        status: 'processing',
        success: true,
        version: '1.0.0',
        versionId: 101,
        workflowRunId: 'wfr_wait',
      });

      await run('mcp', 'publish', 'https://github.com/acme/mcp', '--dir', dir, '--wait', '--json');

      const jsonOutput = JSON.parse(String(consoleSpy.mock.calls.at(-1)?.[0]));
      expect(jsonOutput.wait).toEqual({ reachedPublished: true, status: 'published' });
      expect(mockPersonalClient.market.mcp.listOwnPlugins.query).toHaveBeenCalledTimes(3);
    });

    it('prints diagnostic guidance including workflowRunId when --wait times out on not_validated', async () => {
      const dir = await makeTempDir();
      await writeFile(path.join(dir, MANIFEST_FILENAME), JSON.stringify(validManifest));
      mockPersonalClient.market.mcp.listOwnPlugins.query
        .mockResolvedValueOnce({ data: [] })
        .mockResolvedValue({
          data: [{ identifier: 'acme-mcp', latestVersion: '1.0.0', status: 'not_validated' }],
        });
      mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValue({
        connected: true,
        username: 'octocat',
      });
      mockPersonalClient.market.mcp.publishPlugin.mutate.mockResolvedValue({
        action: 'created',
        identifier: 'acme-mcp',
        message: 'Publication created',
        parsedUrl: { fullName: 'acme/mcp', owner: 'acme', repo: 'mcp' },
        status: 'processing',
        success: true,
        version: '1.0.0',
        versionId: 101,
        workflowRunId: 'wfr_stuck',
      });

      const nowSpy = vi.spyOn(Date, 'now');
      nowSpy
        .mockReturnValueOnce(1000) // deadline = 1000 + 1000 = 2000
        .mockReturnValueOnce(1500) // 1st poll enters loop
        .mockReturnValueOnce(2500); // exits loop

      try {
        await expect(
          run(
            'mcp',
            'publish',
            'https://github.com/acme/mcp',
            '--dir',
            dir,
            '--wait',
            '--timeout',
            '1',
          ),
        ).rejects.toThrow('exit:1');
      } finally {
        nowSpy.mockRestore();
      }

      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('not_validated'));
      const errOut = consoleErrSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
      expect(errOut).toContain('wfr_stuck');
      expect(errOut).toContain('lh market mcp republish acme-mcp');
    });
  });
});
