import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { parseKeyValueArgs, parseStdioCommand } from './introspect';
import {
  discoverProjectMetadata,
  isLocalOrPrivateHttpUrl,
  mergeManifestRefresh,
  normalizePluginIdentifier,
  parseGitHubRepository,
  parsePyprojectToml,
  validateManifestForPublish,
} from './manifest';

describe('market MCP manifest & introspection helpers', () => {
  const tempDirs: string[] = [];

  const makeTempDir = async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'lh-market-manifest-'));
    tempDirs.push(dir);
    return dir;
  };

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { force: true, recursive: true })));
  });

  describe('isLocalOrPrivateHttpUrl', () => {
    it.each([
      'http://localhost:7777/mcp',
      'http://localhost./mcp',
      'http://sub.localhost./mcp',
      'http://[::ffff:7f00:1]/mcp',
      'http://[::ffff:10.1.2.3]/mcp',
      'http://sub.localhost:3000/mcp',
      'http://127.0.0.1:8080/mcp',
      'http://0.0.0.0:3000/mcp',
      'http://[::1]:8080/mcp',
      'http://10.0.0.5/mcp',
      'http://192.168.1.42/mcp',
      'http://172.16.0.10/mcp',
      'http://169.254.169.254/latest',
      'http://host.docker.internal:8000/mcp',
      'http://mybox.local/mcp',
    ])('detects local/private URL %s', (url) => {
      expect(isLocalOrPrivateHttpUrl(url)).toBe(true);
    });

    it.each([
      'https://mcp.noderings.com/mcp',
      'https://api.example.com/v1/mcp',
      'https://1.1.1.1/mcp',
      'https://[::ffff:1.1.1.1]/mcp',
    ])('allows public URL %s', (url) => {
      expect(isLocalOrPrivateHttpUrl(url)).toBe(false);
    });
  });

  describe('parseGitHubRepository & normalizePluginIdentifier', () => {
    it('normalizes HTTPS, SSH, git+, github:, and tree URLs', () => {
      expect(parseGitHubRepository('https://github.com/Acme-Org/My-MCP.git')).toEqual({
        fullName: 'Acme-Org/My-MCP',
        owner: 'Acme-Org',
        repo: 'My-MCP',
        url: 'https://github.com/Acme-Org/My-MCP',
      });
      expect(parseGitHubRepository('git@github.com:acme/mcp.git')?.url).toBe(
        'https://github.com/acme/mcp',
      );
      expect(parseGitHubRepository('github:acme/mcp')?.url).toBe('https://github.com/acme/mcp');
      expect(parseGitHubRepository('https://github.com/acme/mcp/tree/main')?.url).toBe(
        'https://github.com/acme/mcp',
      );
      expect(parseGitHubRepository('https://gitlab.com/acme/mcp')).toBeUndefined();
    });

    it('normalizes identifiers to Market lowercase rules', () => {
      expect(normalizePluginIdentifier('@Acme/My MCP_Server!')).toBe('acme-my-mcp_server');
    });
  });

  describe('parsePyprojectToml & discoverProjectMetadata', () => {
    it('extracts Python project metadata including multi-line keywords and URLs', () => {
      const toml = `
[project]
name = "clickhouse-loom"
version = "1.2.0"
description = "ClickHouse MCP server"
keywords = [
  "mcp",
  "clickhouse",
]
authors = [{ name = "ClickHouse Team", email = "dev@clickhouse.com" }]

[project.urls]
Homepage = "https://clickhouse.com"
Repository = "https://github.com/ClickHouse/loom"
`;
      expect(parsePyprojectToml(toml)).toEqual({
        author: 'ClickHouse Team',
        description: 'ClickHouse MCP server',
        homepage: 'https://clickhouse.com',
        keywords: ['mcp', 'clickhouse'],
        name: 'clickhouse-loom',
        repository: 'https://github.com/ClickHouse/loom',
        version: '1.2.0',
      });
    });

    it('prefers server.json over package.json and ignores localhost remotes', async () => {
      const dir = await makeTempDir();
      await writeFile(
        path.join(dir, 'server.json'),
        JSON.stringify({
          description: 'Official registry description',
          name: 'com.acme/mcp',
          remotes: [
            { type: 'streamable-http', url: 'http://localhost:8080/mcp' },
            { type: 'streamable-http', url: 'https://mcp.acme.dev/mcp' },
          ],
          repository: { url: 'https://github.com/acme/mcp' },
          title: 'Acme Official MCP',
          version: '2.0.0',
          websiteUrl: 'https://acme.dev/mcp',
        }),
      );
      await writeFile(
        path.join(dir, 'package.json'),
        JSON.stringify({
          description: 'Package fallback description',
          keywords: ['acme', 'mcp'],
          name: '@acme/mcp',
          version: '1.9.0',
        }),
      );

      const meta = await discoverProjectMetadata(dir);
      expect(meta.name).toBe('Acme Official MCP');
      expect(meta.version).toBe('2.0.0');
      expect(meta.description).toBe('Official registry description');
      expect(meta.cloudEndpoint).toBe('https://mcp.acme.dev/mcp');
      expect(meta.github?.fullName).toBe('acme/mcp');
      expect(meta.tags).toEqual(['acme', 'mcp']);
      expect(meta.sources).toEqual(['server.json', 'package.json']);
    });
  });

  describe('mergeManifestRefresh', () => {
    it('preserves hand-edited metadata while refreshing tools and computing diff', () => {
      const existing = {
        author: 'Custom Author',
        category: 'developer',
        description: 'Hand-crafted description',
        identifier: 'acme-mcp',
        localizations: [{ description: '中文描述', locale: 'zh-CN', name: 'Acme' }],
        name: 'Acme Studio',
        prompts: [],
        resources: [],
        tags: ['custom-tag'],
        tools: [{ name: 'search' }, { name: 'legacy_tool' }],
        version: '1.0.0',
      };

      const { diff, manifest } = mergeManifestRefresh(existing, {
        tools: [{ name: 'search' }, { name: 'fetch_doc' }, { name: 'run_query' }],
        version: '1.1.0',
      });

      expect(manifest.category).toBe('developer');
      expect(manifest.description).toBe('Hand-crafted description');
      expect(manifest.localizations).toEqual(existing.localizations);
      expect(manifest.tags).toEqual(['custom-tag']);
      expect(manifest.version).toBe('1.1.0');
      expect(diff).toEqual({
        addedTools: ['fetch_doc', 'run_query'],
        promptsAfter: 0,
        promptsBefore: 0,
        removedTools: ['legacy_tool'],
        resourcesAfter: 0,
        resourcesBefore: 0,
        toolsAfter: 3,
        toolsBefore: 2,
        versionFrom: '1.0.0',
        versionTo: '1.1.0',
      });
    });
  });

  describe('validateManifestForPublish', () => {
    it('reports localhost cloudEndpoint, invalid category, bad identifier, and duplicate locales', () => {
      const result = validateManifestForPublish(
        {
          category: 'nonexistent',
          cloudEndpoint: 'http://localhost:7777/mcp',
          description: '',
          identifier: 'Bad_ID!',
          localizations: [
            { description: 'a', locale: 'zh-CN', name: 'A' },
            { description: 'b', locale: 'zh-CN', name: 'B' },
          ],
          name: 'Demo',
          version: '1.0.0',
        },
        { gitUrl: 'https://gitlab.com/acme/demo', mode: 'first' },
      );

      expect(result.errors.some((e) => e.includes('Invalid "identifier"'))).toBe(true);
      expect(result.errors.some((e) => e.includes('Missing required field "description"'))).toBe(
        true,
      );
      expect(result.errors.some((e) => e.includes('Invalid GitHub repository URL'))).toBe(true);
      expect(result.errors.some((e) => e.includes('Invalid "category"'))).toBe(true);
      expect(result.errors.some((e) => e.includes('local or private network address'))).toBe(true);
      expect(result.errors.some((e) => e.includes('Duplicate localization locale "zh-CN"'))).toBe(
        true,
      );
      expect(result.warnings.some((w) => w.includes('0 tools'))).toBe(true);
    });

    const validateConfig = (configSchema: Record<string, unknown> | null, setupSteps?: string[]) =>
      validateManifestForPublish(
        {
          deploymentOptions: [
            {
              connection: { configSchema, type: 'http', url: 'https://mcp.acme.dev/mcp' },
              installationDetails: setupSteps && { setupSteps },
              installationMethod: 'none',
            },
          ],
          description: 'Remote MCP server',
          identifier: 'acme-mcp',
          name: 'Acme MCP',
          version: '1.0.0',
        },
        { gitUrl: 'https://github.com/acme/mcp', mode: 'first' },
      );

    it.each([
      { properties: { API_KEY: { anyOf: [{ default: 'fixture-only' }] } } },
      { properties: { token: { oneOf: [{ allOf: [{ const: 'fixture-only' }] }] } } },
      { patternProperties: { password: { items: { examples: ['fixture-only'] } } } },
      { properties: { token: { enum: ['{{TOKEN}}', 'fixture-only'] } } },
      { default: { properties: { clientSecret: 'fixture-only' } } },
      { const: [{ nested: { password: 'fixture-only' } }] },
      { examples: [{ settings: [{ token: 'fixture-only' }] }] },
      { examples: ['https://example.com/?token=fixture-only'] },
      { default: { nested: ['Bearer fixture-only'] } },
    ])('rejects nested configSchema secrets without echoing them (%#)', (schema) => {
      const result = validateConfig(schema);
      expect(result.errors).toEqual([expect.stringMatching(/configSchema.*secret/)]);
      expect(result.errors[0]).not.toContain('fixture-only');
      expect(result.payload).toBeUndefined();
    });

    it('allows nested placeholders, ordinary values and schema metadata', () => {
      const result = validateConfig({
        default: { API_KEY: '{{API_KEY}}', region: 'us-east-1' },
        properties: {
          API_KEY: { anyOf: [{ default: '${API_KEY}' }, { type: 'null' }], title: 'API key' },
          default: { examples: ['ordinary'] },
          pageToken: { oneOf: [{ const: 'next' }] },
        },
      });
      expect(result.errors).toEqual([]);
      expect(result.payload).toBeDefined();
    });

    it('counts the serialized configSchema in UTF-8 bytes and accepts exactly 32 KiB', () => {
      const description = '界'.repeat(10_000) + 'a'.repeat(2768 - '{"description":""}'.length);
      expect(validateConfig({ description }).errors).toEqual([]);
      expect(validateConfig({ description: description + 'a' }).errors).toEqual([
        expect.stringContaining('configSchema must be at most 32768 bytes'),
      ]);
    });

    it('rejects installationDetails over 32 KiB even with fewer than 32768 characters', () => {
      const steps = Array.from({ length: 11 }, () => '界'.repeat(1000));
      expect(validateConfig(null, steps).errors).toEqual([
        expect.stringContaining('installationDetails must be at most 32768 bytes'),
      ]);
    });
  });

  describe('parseKeyValueArgs & parseStdioCommand', () => {
    it('parses repeatable --env and --header values cleanly', () => {
      expect(parseKeyValueArgs(['API_KEY=abc=123', 'MODE=prod'], '=', '--env')).toEqual({
        API_KEY: 'abc=123',
        MODE: 'prod',
      });
      expect(
        parseKeyValueArgs(['Authorization: Bearer tok:en', 'X-Org: acme'], ':', '--header'),
      ).toEqual({
        'Authorization': 'Bearer tok:en',
        'X-Org': 'acme',
      });
      expect(() => parseKeyValueArgs(['BROKEN'], '=', '--env')).toThrow('Expected KEY=VALUE');
    });

    it.each(['--env', '--header'])('does not print malformed %s values', (flag) => {
      const parse = () =>
        parseKeyValueArgs(['sensitive-placeholder'], flag === '--env' ? '=' : ':', flag);
      expect(parse).toThrow('Expected');
      expect(parse).not.toThrow('sensitive-placeholder');
    });

    it('parses stdio commands safely and rejects shell operators', () => {
      expect(parseStdioCommand('node "/tmp/my app/index.js" --flag $PORT')).toEqual({
        args: ['/tmp/my app/index.js', '--flag', '$PORT'],
        command: 'node',
      });
      expect(() => parseStdioCommand('npx mcp | tee log.txt')).toThrow('Unsupported shell syntax');
    });

    it('preserves owner override fields and rejects secrets in validateManifestForPublish', () => {
      const valid = validateManifestForPublish(
        {
          artifacts: null,
          cloudEndpoint: null,
          deploymentOptions: [],
          description: 'Remote MCP server without npm artifact',
          identifier: 'acme-mcp',
          name: 'Acme MCP',
          version: '1.0.0',
        },
        { mode: 'update' },
      );
      expect(valid.errors).toEqual([]);
      expect(valid.payload).toMatchObject({
        input: {
          data: { artifacts: null, cloudEndpoint: null, deploymentOptions: [] },
          identifier: 'acme-mcp',
        },
        mode: 'update',
      });

      const refreshed = mergeManifestRefresh(
        {
          artifacts: null,
          cloudEndpoint: null,
          deploymentOptions: [],
          identifier: 'acme-mcp',
          name: 'Acme MCP',
          version: '1.0.0',
        },
        { version: '1.0.1' },
      );
      expect(refreshed.manifest.cloudEndpoint).toBeNull();
      expect(refreshed.manifest.artifacts).toBeNull();
      expect(refreshed.manifest.deploymentOptions).toEqual([]);

      const invalid = validateManifestForPublish(
        {
          deploymentOptions: [
            {
              connection: { type: 'http', url: 'https://mcp.acme.dev/mcp' },
              installationMethod: 'none',
              oauth: { clientSecret: 's3cr3t', type: 'public' } as any,
            },
          ],
          identifier: 'acme-mcp',
          name: 'Acme MCP',
          version: '1.0.0',
        },
        { mode: 'update' },
      );
      expect(invalid.payload).toBeUndefined();
      expect(invalid.errors.length).toBeGreaterThan(0);

      const prefixedSecret = validateManifestForPublish(
        {
          deploymentOptions: [
            {
              connection: { type: 'http', url: 'https://mcp.acme.dev/mcp' },
              installationDetails: { env: { OPENAI_API_KEY: 'live-secret-value' } },
              installationMethod: 'none',
            },
          ],
          identifier: 'acme-mcp',
          name: 'Acme MCP',
          version: '1.0.0',
        },
        { mode: 'update' },
      );
      expect(prefixedSecret.payload).toBeUndefined();
      expect(prefixedSecret.errors.length).toBeGreaterThan(0);

      const templateAllowed = validateManifestForPublish(
        {
          deploymentOptions: [
            {
              connection: { type: 'http', url: 'https://mcp.acme.dev/mcp' },
              installationDetails: { env: { OPENAI_API_KEY: '{{OPENAI_API_KEY}}' } },
              installationMethod: 'none',
            },
          ],
          identifier: 'acme-mcp',
          name: 'Acme MCP',
          tools: [{ name: 'search' }],
          version: '1.0.0',
        },
        { mode: 'update' },
      );
      expect(templateAllowed.errors).toEqual([]);
      expect(templateAllowed.payload).toBeDefined();

      const nonWeb = validateManifestForPublish(
        {
          deploymentOptions: [
            {
              connection: { type: 'sse', url: 'https://mcp.acme.dev/sse' },
              installationMethod: 'none',
            },
            {
              connection: { type: 'websocket', url: 'wss://mcp.acme.dev/ws' },
              installationMethod: 'none',
            },
          ],
          identifier: 'acme-mcp',
          name: 'Acme MCP',
          tools: [{ name: 'search' }],
          version: '1.0.0',
        },
        { mode: 'update' },
      );
      expect(nonWeb.errors).toEqual([]);
      expect(nonWeb.warnings.some((w) => w.includes('sse/websocket'))).toBe(true);
    });
  });
});
