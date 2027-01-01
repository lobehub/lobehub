import { mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import writeFileAtomic from 'write-file-atomic';

import { createBaseProgram } from '../../programBase';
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

vi.mock('write-file-atomic', async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof writeFileAtomic }>();
  return { default: vi.fn(actual.default) };
});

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
    const program = createBaseProgram();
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
    it('refuses to overwrite a symbolic link or its target with --force', async () => {
      const dir = await makeTempDir();
      const target = path.join(await makeTempDir(), 'notes.txt');
      const manifest = path.join(dir, MANIFEST_FILENAME);
      await writeFile(target, 'Keep these notes');
      await symlink(target, manifest);

      await expect(
        run('mcp', 'init', '--dir', dir, '--identifier', 'fresh-mcp', '--force'),
      ).rejects.toThrow('exit:1');
      expect(await readFile(target, 'utf8')).toBe('Keep these notes');
      expect(await readlink(manifest)).toBe(target);
    });

    it('replaces a damaged manifest only when --force is used on its own', async () => {
      const dir = await makeTempDir();
      const file = path.join(dir, MANIFEST_FILENAME);
      const damaged = '{"identifier":';
      await writeFile(file, damaged);
      const args = ['mcp', 'init', '--dir', dir, '--identifier', 'fresh-mcp'];

      for (const flags of [[], ['--refresh'], ['--refresh', '--force']]) {
        await expect(run(...args, ...flags)).rejects.toThrow('exit:1');
        expect(await readFile(file, 'utf8')).toBe(damaged);
      }

      await run(...args, '--force');
      expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ identifier: 'fresh-mcp' });
    });

    it.each([true, false])(
      'preserves a production endpoint on refresh (authBlocked=%s)',
      async (authBlocked) => {
        const dir = await makeTempDir();
        const file = path.join(dir, MANIFEST_FILENAME);
        const original = {
          identifier: 'sample',
          name: 'Sample',
          version: '1.2.3',
          cloudEndpoint: 'https://prod.example.com/mcp',
          tools: [{ name: 'old' }],
        };
        await writeFile(file, JSON.stringify(original));
        await writeFile(path.join(dir, 'package.json'), JSON.stringify({ version: '1.0.0' }));
        mockInspectServer.mockResolvedValue({
          authBlocked,
          prompts: [],
          resources: [],
          tools: [{ name: 'new' }],
        });
        await run(
          'mcp',
          'init',
          '--refresh',
          '--dir',
          dir,
          '--url',
          'https://stage.example.com/mcp',
        );
        expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({
          cloudEndpoint: original.cloudEndpoint,
          tools: authBlocked ? original.tools : [{ name: 'new' }],
          version: authBlocked ? '1.2.3' : '1.0.0',
        });
        await run(
          'mcp',
          'init',
          '--refresh',
          '--dir',
          dir,
          '--cloud-endpoint',
          'https://new.example.com/mcp',
        );
        expect(JSON.parse(await readFile(file, 'utf8')).cloudEndpoint).toBe(
          'https://new.example.com/mcp',
        );
      },
    );

    it('leaves the original manifest intact if the atomic replacement fails', async () => {
      const dir = await makeTempDir();
      const file = path.join(dir, MANIFEST_FILENAME);
      const original = JSON.stringify({ identifier: 'sample', name: 'Sample', version: '1.0.0' });
      await writeFile(file, original);
      vi.mocked(writeFileAtomic).mockRejectedValueOnce(new Error('disk full'));
      await expect(
        run('mcp', 'init', '--dir', dir, '--refresh', '--name', 'New name'),
      ).rejects.toThrow('exit:1');
      expect(await readFile(file, 'utf8')).toBe(original);
    });

    it.each([
      'https://mcp.example.com/mcp?api_key=placeholder-value',
      'http://localhost./mcp',
      'http://[::ffff:127.0.0.1]/mcp',
    ])('only uses a private or credentialed URL for inspection (%s)', async (url) => {
      const dir = await makeTempDir();
      mockInspectServer.mockResolvedValue({
        authBlocked: true,
        prompts: [],
        resources: [],
        tools: [],
      });
      await run(
        'mcp',
        'init',
        '--dir',
        dir,
        '--identifier',
        'sample',
        '--url',
        url,
        '--header',
        'Authorization: Bearer placeholder-value',
        '--json',
      );
      expect(mockInspectServer).toHaveBeenCalledWith(expect.objectContaining({ url }));
      const content = await readFile(path.join(dir, MANIFEST_FILENAME), 'utf8');
      expect(JSON.parse(content).cloudEndpoint).toBeUndefined();
      expect(
        JSON.stringify([consoleSpy.mock.calls, consoleErrSpy.mock.calls, content]),
      ).not.toContain('placeholder-value');
    });

    it('keeps probe secrets out of failure diagnostics', async () => {
      const dir = await makeTempDir();
      mockInspectServer.mockRejectedValue(new Error('Unauthorized: demo-credential'));
      await expect(
        run(
          'mcp',
          'init',
          '--dir',
          dir,
          '--stdio',
          'node app.js',
          '--env',
          'API_KEY=demo-credential',
        ),
      ).rejects.toThrow('exit:1');
      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain('demo-credential');
    });

    it('does not save credentials from server.json or echo a rejected explicit endpoint', async () => {
      const dir = await makeTempDir();
      const url = 'https://app.example.com/mcp?access_token=placeholder-value';
      await writeFile(
        path.join(dir, 'server.json'),
        JSON.stringify({ name: 'sample', remotes: [{ url }] }),
      );
      await run('mcp', 'init', '--dir', dir, '--json');
      expect(await readFile(path.join(dir, MANIFEST_FILENAME), 'utf8')).not.toContain(
        'placeholder-value',
      );
      await expect(
        run('mcp', 'init', '--dir', dir, '--refresh', '--cloud-endpoint', url),
      ).rejects.toThrow('exit:1');
      expect(JSON.stringify([consoleSpy.mock.calls, errorSpy.mock.calls])).not.toContain(
        'placeholder-value',
      );
    });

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
    it.each(['Repository', '"Repository"', "'Repository'"])(
      'infers the same plugin and repository from a pyproject.toml %s key',
      async (key) => {
        const dir = await makeTempDir();
        const gitUrl = 'https://github.com/acme/mcp';
        await writeFile(
          path.join(dir, 'pyproject.toml'),
          `[project]
name = "sample-mcp"
version = "1.0.0"
description = "Python server for Acme tools"

[project.urls]
${key} = "${gitUrl}"
`,
        );
        mockPersonalClient.market.mcp.listOwnPlugins.query.mockResolvedValue({
          data: [],
          supportsPublishing: true,
        });
        mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValue({ connected: true });

        await run('mcp', 'init', '--dir', dir, '--category', 'tools');
        await run('mcp', 'publish', '--dir', dir, '--dry-run', '--json');

        expect(JSON.parse(String(consoleSpy.mock.calls.at(-1)?.[0]))).toMatchObject({
          gitUrl,
          identifier: 'acme-mcp',
          mode: 'first',
        });
        expect(mockPersonalClient.market.mcp.publishPlugin.mutate).not.toHaveBeenCalled();
      },
    );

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

    const setupPublish = async (overrides: Record<string, unknown> = {}, owned = false) => {
      const dir = await makeTempDir();
      await writeFile(
        path.join(dir, MANIFEST_FILENAME),
        JSON.stringify({ ...validManifest, ...overrides }),
      );
      await writeFile(
        path.join(dir, 'package.json'),
        JSON.stringify({ repository: 'https://github.com/acme/mcp' }),
      );
      mockPersonalClient.market.mcp.listOwnPlugins.query.mockResolvedValue({
        supportsPublishing: true,
        data: owned
          ? [{ identifier: 'acme-mcp', latestVersion: '1.0.0', status: 'published' }]
          : [],
      });
      mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValue({ connected: true });
      return dir;
    };

    it.each([
      { homepage: '' },
      { tags: 'text' },
      { tools: ['lookup'] },
      { cloudEndpoint: '' },
      { cloudEndpoint: 'https://mcp.example.com/mcp?token=placeholder-value' },
      { localizations: [{ locale: 'en', name: 'Test', description: 'Test', tags: [''] }] },
    ])('rejects invalid payloads in both preflight modes (%j)', async (overrides) => {
      for (const owned of [false, true]) {
        const dir = await setupPublish(overrides, owned);
        await expect(run('mcp', 'publish', '--dir', dir, '--dry-run')).rejects.toThrow('exit:1');
      }
      expect(JSON.stringify(consoleErrSpy.mock.calls)).not.toContain('placeholder-value');
    });

    it.each([['--repo', 'https://github.com/acme/b'], ['https://github.com/acme/b']])(
      'never discards explicit repository %s on an update',
      async (...args) => {
        const dir = await setupPublish({}, true);
        for (const extra of [['--dry-run'], []]) {
          await expect(run('mcp', 'publish', '--dir', dir, ...args, ...extra)).rejects.toThrow(
            'exit:1',
          );
        }
        expect(mockPersonalClient.market.mcp.publishPluginVersion.mutate).not.toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('repository'));
      },
    );

    it('rejects old servers before offering a dry run or attempting a mutation', async () => {
      const dir = await setupPublish();
      mockPersonalClient.market.mcp.listOwnPlugins.query.mockResolvedValue({ data: [] });
      for (const extra of [['--dry-run'], []]) {
        await expect(run('mcp', 'publish', '--dir', dir, ...extra)).rejects.toThrow('exit:1');
      }
      expect(mockPersonalClient.market.mcp.publishPlugin.mutate).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('upgrade'));
    });

    it('rejects manifest overrides before dry-run or mutation when server lacks supportsManifestOverrides', async () => {
      const dir = await setupPublish({ deploymentOptions: [] }, true);
      for (const extra of [['--dry-run'], []]) {
        await expect(run('mcp', 'publish', '--dir', dir, ...extra)).rejects.toThrow('exit:1');
      }
      expect(mockPersonalClient.market.mcp.publishPluginVersion.mutate).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('manifest overrides'));
    });

    it('distinguishes clearing the endpoint from leaving it untouched in a JSON dry run', async () => {
      for (const cloudEndpoint of [undefined, null]) {
        const dir = await setupPublish({ artifacts: null, cloudEndpoint }, true);
        mockPersonalClient.market.mcp.listOwnPlugins.query.mockResolvedValue({
          data: [{ identifier: 'acme-mcp', latestVersion: '1.0.0', status: 'published' }],
          supportsManifestOverrides: true,
          supportsPublishing: true,
        });

        await run('mcp', 'publish', '--dir', dir, '--dry-run', '--json');

        expect(JSON.parse(String(consoleSpy.mock.calls.at(-1)?.[0])).requestedOverrides).toEqual(
          cloudEndpoint === null ? ['artifacts', 'cloudEndpoint'] : ['artifacts'],
        );
      }
      expect(mockPersonalClient.market.mcp.publishPluginVersion.mutate).not.toHaveBeenCalled();
    });

    it('fails without printing success when server omits appliedOverrides on a mixed-pod publish', async () => {
      const dir = await setupPublish({ deploymentOptions: [] }, true);
      mockPersonalClient.market.mcp.listOwnPlugins.query.mockResolvedValue({
        data: [{ identifier: 'acme-mcp', latestVersion: '1.0.0', status: 'published' }],
        supportsManifestOverrides: true,
        supportsPublishing: true,
      });
      mockPersonalClient.market.mcp.publishPluginVersion.mutate.mockResolvedValue({
        action: 'updated',
        identifier: 'acme-mcp',
        version: '1.0.0',
      });

      await expect(run('mcp', 'publish', '--dir', dir)).rejects.toThrow('exit:1');
      const stdout = consoleSpy.mock.calls.flat().join('\n');
      expect(stdout).not.toContain('Updated');
      expect(stdout).not.toContain('Published');
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('deploymentOptions'));
    });

    it('succeeds when server confirms supportsManifestOverrides and appliedOverrides', async () => {
      const dir = await setupPublish({ deploymentOptions: [] }, true);
      mockPersonalClient.market.mcp.listOwnPlugins.query.mockResolvedValue({
        data: [{ identifier: 'acme-mcp', latestVersion: '1.0.0', status: 'published' }],
        supportsManifestOverrides: true,
        supportsPublishing: true,
      });
      mockPersonalClient.market.mcp.publishPluginVersion.mutate.mockResolvedValue({
        action: 'updated',
        appliedOverrides: ['deploymentOptions'],
        identifier: 'acme-mcp',
        version: '1.0.0',
      });

      await run('mcp', 'publish', '--dir', dir);
      const stdout = consoleSpy.mock.calls.flat().join('\n');
      expect(stdout).toContain('Updated');
    });

    it('keeps the directory and explicit repo when directing users to publish', async () => {
      const dir = await setupPublish();
      await run(
        'mcp',
        'publish',
        '--dir',
        dir,
        '--repo',
        'https://github.com/acme/other',
        '--dry-run',
      );
      const output = consoleSpy.mock.calls.flat().join('\n');
      expect(output).toContain('https://github.com/acme/other');
      expect(output).toContain('same command');
      expect(output).not.toContain('`lh market mcp publish`');
    });

    it('does not accept a published status received after the deadline', async () => {
      const dir = await setupPublish({}, true);
      const mcp = mockPersonalClient.market.mcp;
      mcp.publishPluginVersion.mutate.mockResolvedValue({
        action: 'updated',
        identifier: 'acme-mcp',
        version: '1.0.0',
      });
      const program = createBaseProgram().exitOverride();
      registerMarketMcpCommand(program.command('market'), {
        sleep: async (ms) => {
          vi.advanceTimersByTime(ms);
        },
      });
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      try {
        await expect(
          program.parseAsync([
            'node',
            'lh',
            'market',
            'mcp',
            'publish',
            '--dir',
            dir,
            '--wait',
            '--timeout',
            '1',
            '--json',
          ]),
        ).rejects.toThrow('exit:1');
        expect(mcp.listOwnPlugins.query).toHaveBeenCalledTimes(1);
        expect(JSON.parse(String(consoleSpy.mock.calls.at(-1)?.[0])).wait.reachedPublished).toBe(
          false,
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it('cancels an in-flight read at the wait deadline', async () => {
      const dir = await setupPublish({}, true);
      const mcp = mockPersonalClient.market.mcp;
      const entry = { identifier: 'acme-mcp', latestVersion: '1.0.0', status: 'published' };
      mcp.publishPluginVersion.mutate.mockResolvedValue({
        action: 'updated',
        identifier: 'acme-mcp',
        version: '1.0.0',
      });
      let aborted = false;
      mcp.listOwnPlugins.query
        .mockResolvedValueOnce({ data: [entry], supportsPublishing: true })
        .mockImplementationOnce(
          (_input: unknown, { signal }: { signal: AbortSignal }) =>
            new Promise((_, reject) => {
              signal.addEventListener(
                'abort',
                () => {
                  aborted = true;
                  reject(signal.reason);
                },
                { once: true },
              );
            }),
        );
      await expect(
        run('mcp', 'publish', '--dir', dir, '--wait', '--timeout', '1', '--json'),
      ).rejects.toThrow('exit:1');
      expect(aborted).toBe(true);
      expect(JSON.parse(String(consoleSpy.mock.calls.at(-1)?.[0])).wait).toMatchObject({
        reachedPublished: false,
        status: 'unknown',
      });
    });

    it('auto-detects gitUrl and publishes a new plugin when not yet owned', async () => {
      const dir = await makeTempDir();
      await writeFile(path.join(dir, MANIFEST_FILENAME), JSON.stringify(validManifest));
      await writeFile(
        path.join(dir, 'package.json'),
        JSON.stringify({ repository: 'https://github.com/acme/mcp' }),
      );
      mockPersonalClient.market.mcp.listOwnPlugins.query.mockResolvedValue({
        data: [],
        supportsPublishing: true,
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
      expect(output).toContain('Submitted');
      expect(output).not.toContain('Published');
      expect(output).not.toContain('https://lobehub.com/mcp/acme-mcp');
    });

    it('automatically routes to publishPluginVersion when caller already owns the plugin', async () => {
      const dir = await makeTempDir();
      await writeFile(
        path.join(dir, MANIFEST_FILENAME),
        JSON.stringify({ ...validManifest, version: '1.1.0' }),
      );
      mockPersonalClient.market.mcp.listOwnPlugins.query.mockResolvedValue({
        data: [{ identifier: 'acme-mcp', latestVersion: '1.0.0', status: 'published' }],
        supportsPublishing: true,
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
      mockPersonalClient.market.mcp.listOwnPlugins.query.mockResolvedValue({
        data: [],
        supportsPublishing: true,
      });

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
      mockPersonalClient.market.mcp.listOwnPlugins.query.mockResolvedValue({
        data: [],
        supportsPublishing: true,
      });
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
      mockPersonalClient.market.mcp.listOwnPlugins.query.mockResolvedValue({
        data: [],
        supportsPublishing: true,
      });
      mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValue({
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
        .mockResolvedValueOnce({ data: [], supportsPublishing: true })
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
        .mockResolvedValueOnce({ data: [], supportsPublishing: true })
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
        .mockReturnValueOnce(1501) // after sleep
        .mockReturnValueOnce(1502) // after query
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

    it('suggests --private-repos when first publish fails with push access error', async () => {
      const dir = await makeTempDir();
      await writeFile(path.join(dir, MANIFEST_FILENAME), JSON.stringify(validManifest));
      mockPersonalClient.market.mcp.listOwnPlugins.query.mockResolvedValueOnce({
        data: [],
        supportsPublishing: true,
      });
      mockPersonalClient.market.mcp.getGithubStatus.query.mockResolvedValueOnce({
        connected: true,
        username: 'octocat',
      });
      mockPersonalClient.market.mcp.publishPlugin.mutate.mockRejectedValueOnce(
        new Error('GitHub user "octocat" does not have push access to repository "acme/mcp".'),
      );

      await expect(
        run('mcp', 'publish', 'https://github.com/acme/mcp', '--dir', dir),
      ).rejects.toThrow('exit:1');

      const errOut = consoleErrSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
      expect(errOut).toContain('lh market github connect --force');
      expect(errOut).toContain('lh market github connect --private-repos');
    });
  });
});
