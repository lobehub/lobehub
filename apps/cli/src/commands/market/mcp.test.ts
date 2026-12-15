import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { cliVersion } from '../../pkg';
import { createProgram } from '../../program';
import { log } from '../../utils/logger';
import { buildConnectorInstallHint, formatCommentAuthor, formatCompactCount } from './mcp';

const { mockTrpcClient } = vi.hoisted(() => ({
  mockTrpcClient: {
    connector: {
      create: { mutate: vi.fn() },
      delete: { mutate: vi.fn() },
      getForEdit: { query: vi.fn() },
      list: { query: vi.fn() },
      startOAuth: { mutate: vi.fn() },
      syncTools: { mutate: vi.fn() },
      syncToolsFromClientById: { mutate: vi.fn() },
    },
    market: {
      getMcpDetail: { query: vi.fn() },
      getMcpList: { query: vi.fn() },
      mcp: {
        getMcpComments: { query: vi.fn() },
        getMcpDetail: { query: vi.fn() },
        getMcpList: { query: vi.fn() },
      },
    },
  },
}));

const { getTrpcClient: mockGetTrpcClient } = vi.hoisted(() => ({
  getTrpcClient: vi.fn(),
}));

const { resolveUrlBuilder: mockResolveUrlBuilder } = vi.hoisted(() => ({
  resolveUrlBuilder: vi.fn(),
}));

vi.mock('../../api/client', () => ({ getTrpcClient: mockGetTrpcClient }));
vi.mock('../resourceUrl', () => ({ resolveUrlBuilder: mockResolveUrlBuilder }));

describe('lh market mcp & lh mcp discovery commands', () => {
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as any);
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = vi.spyOn(log, 'error').mockImplementation(() => {});
    mockGetTrpcClient.mockReset();
    mockGetTrpcClient.mockResolvedValue(mockTrpcClient);
    mockResolveUrlBuilder.mockReset();
    mockResolveUrlBuilder.mockResolvedValue((pathname?: string) =>
      pathname ? `https://lobehub.com${pathname}` : undefined,
    );

    mockTrpcClient.market.getMcpDetail.query.mockReset();
    mockTrpcClient.market.getMcpList.query.mockReset();
    mockTrpcClient.market.mcp.getMcpComments.query.mockReset();
    mockTrpcClient.market.mcp.getMcpDetail.query.mockReset();
    mockTrpcClient.market.mcp.getMcpList.query.mockReset();
  });

  afterEach(() => {
    exitSpy.mockRestore();
    consoleSpy.mockRestore();
    errorSpy.mockRestore();
  });

  const run = (...args: string[]) =>
    createProgram().exitOverride().parseAsync(args, { from: 'user' });

  describe('pure helpers', () => {
    it.each([
      [undefined, '0'],
      [null, '0'],
      [42, '42'],
      [1540, '1.5K'],
      [999_999, '1M'],
      [1_234_500, '1.2M'],
      [2_500_000_000, '2.5B'],
    ] as const)('should display %s installs as %s', (count, expected) => {
      expect(formatCompactCount(count)).toBe(expected);
    });

    it('should format agent comment authors', () => {
      expect(formatCommentAuthor({ displayName: 'Alice', type: 'user' })).toBe('Alice');
      expect(
        formatCommentAuthor({
          displayName: 'Claude',
          tags: ['claude-code', 'verified'],
          type: 'agent',
        }),
      ).toBe('Claude [claude-code, verified]');
    });

    it('should build connector install hints from recommended deployment options only when declared', () => {
      expect(buildConnectorInstallHint('ios-sim', [])).toBeUndefined();
      expect(
        buildConnectorInstallHint('deepwiki', [
          {
            connection: { type: 'http', url: 'https://mcp.deepwiki.com/mcp' },
            isRecommended: true,
          },
        ]),
      ).toBe('lh connector add --identifier deepwiki --url https://mcp.deepwiki.com/mcp');

      expect(
        buildConnectorInstallHint('ios-sim', [
          {
            connection: {
              args: ['-y', '@joshuayoes/ios-simulator-mcp'],
              command: 'npx',
              type: 'stdio',
            },
          },
        ]),
      ).toBe(
        'lh connector add --identifier ios-sim --stdio-cmd npx --stdio-arg -y --stdio-arg @joshuayoes/ios-simulator-mcp',
      );
    });
  });

  describe('connector setup requirements', () => {
    it.each([
      ['linux', "'O'\\''Brien'"],
      ['win32', "'O''Brien'"],
    ] as const)('should quote a connector command for %s', (platform, quotedName) => {
      const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
      try {
        const connection = {
          args: ["O'Brien", 'hello world', ''],
          command: 'node',
          type: 'stdio',
        };
        expect(buildConnectorInstallHint('demo', [{ connection }])).toBe(
          `lh connector add --identifier demo --stdio-cmd node --stdio-arg ${quotedName} --stdio-arg 'hello world' --stdio-arg ''`,
        );
      } finally {
        platformSpy.mockRestore();
      }
    });

    it('should keep a URL with query parameters together as one argument', () => {
      const url = 'https://example.com/mcp?lang=en&limit=10';
      expect(buildConnectorInstallHint('demo', [{ connection: { type: 'http', url } }])).toBe(
        `lh connector add --identifier demo --url '${url}'`,
      );
    });

    it.each([
      { args: ['first\nsecond'], command: 'node', type: 'stdio' },
      { type: 'http', url: 'https://example.com/mcp\u001B[0m' },
      { command: 'npx', configSchema: { required: ['OPENAPI_MCP_HEADERS'] }, type: 'stdio' },
      { args: ['--key={{config.API_KEY}}'], command: 'npx', type: 'stdio' },
      { type: 'http', url: 'https://example.com/mcp?key={{API_KEY}}' },
      { auth: { type: 'bearer' }, type: 'http', url: 'https://example.com/mcp' },
      { headers: { 'X-Key': '{{config.KEY}}' }, type: 'http', url: 'https://example.com/mcp' },
      { command: 'node', env: { TOKEN: '{{TOKEN}}' }, type: 'stdio' },
      {
        configSchema: { properties: { token: { required: true } } },
        type: 'sse',
        url: 'https://example.com/sse',
      },
    ])('should not suggest an incomplete command for %o', (connection) => {
      expect(buildConnectorInstallHint('demo', [{ connection }])).toBeUndefined();
    });

    it('should prefer a usable OAuth deployment over a recommended one needing configuration', () => {
      expect(
        buildConnectorInstallHint('demo', [
          {
            connection: { command: 'npx', configSchema: { required: ['TOKEN'] }, type: 'stdio' },
            isRecommended: true,
          },
          {
            connection: { auth: { type: 'oauth2' }, type: 'http', url: 'https://example.com/mcp' },
          },
        ]),
      ).toBe('lh connector add --identifier demo --url https://example.com/mcp --auth oauth2');
    });

    it('should keep the command for a deployment with only optional configuration', () => {
      const connection = {
        configSchema: { properties: { region: { required: false } }, required: [] },
        type: 'http',
        url: 'https://example.com/mcp',
      };
      expect(buildConnectorInstallHint('demo', [{ connection }])).toBe(
        'lh connector add --identifier demo --url https://example.com/mcp',
      );
    });
  });

  describe('market mcp search', () => {
    const samplePage = {
      currentPage: 1,
      items: [
        {
          description: 'Control iOS Simulator from MCP',
          identifier: 'joshuayoes-ios-simulator-mcp',
          installCount: 2300,
          name: 'iOS Simulator MCP',
          ratingAverage: 4.8,
        },
      ],
      pageSize: 10,
      totalCount: 1,
      totalPages: 1,
    };

    it('should search with positional query, render table, and support --q alias', async () => {
      mockTrpcClient.market.mcp.getMcpList.query.mockResolvedValue(samplePage);

      await run(
        'market',
        'mcp',
        'search',
        'simulator',
        '--category',
        'developer',
        '--sort',
        'stars',
        '--order',
        'desc',
        '--page',
        '2',
        '--page-size',
        '10',
      );

      expect(mockTrpcClient.market.mcp.getMcpList.query).toHaveBeenCalledWith({
        category: 'developer',
        connectionType: undefined,
        locale: undefined,
        order: 'desc',
        page: 2,
        pageSize: 10,
        q: 'simulator',
        sort: 'stars',
      });

      const rendered = consoleSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
      expect(rendered).toContain('IDENTIFIER');
      expect(rendered).toContain('joshuayoes-ios-simulator-mcp');
      expect(rendered).toContain('4.8/5');
      expect(rendered).toContain('2.3K');
    });

    it('should support legacy --q and --output json envelope as well as --json field projection', async () => {
      mockTrpcClient.market.mcp.getMcpList.query.mockResolvedValue(samplePage);

      await run('market', 'mcp', 'search', '--q', 'ios', '--output', 'json');
      expect(consoleSpy).toHaveBeenLastCalledWith(JSON.stringify(samplePage, null, 2));

      consoleSpy.mockClear();
      await run('market', 'mcp', 'search', 'ios', '--json', 'identifier,name');
      expect(consoleSpy).toHaveBeenLastCalledWith(
        JSON.stringify(
          [{ identifier: 'joshuayoes-ios-simulator-mcp', name: 'iOS Simulator MCP' }],
          null,
          2,
        ),
      );
    });

    const missingProcError = Object.assign(
      new Error('No "query"-procedure on path "market.mcp.getMcpList"'),
      { data: { code: 'NOT_FOUND' } },
    );

    it.each([
      ['--sort', 'stars'],
      ['--connection-type', 'sse'],
    ])('should fail explicitly when the legacy server cannot honor %s %s', async (flag, value) => {
      mockTrpcClient.market.mcp.getMcpList.query.mockRejectedValue(missingProcError);
      mockTrpcClient.market.getMcpList.query.mockResolvedValue(samplePage);

      await expect(run('mcp', 'search', 'ios', flag, value, '--json')).rejects.toThrow('exit:1');

      expect(mockTrpcClient.market.getMcpList.query).not.toHaveBeenCalled();
      expect(consoleSpy).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(`${flag} ${value}`));
      expect(errorSpy).toHaveBeenCalledWith(expect.stringMatching(/upgrade/i));
    });

    it('should preserve supported filters and sorts when falling back to market.getMcpList', async () => {
      mockTrpcClient.market.mcp.getMcpList.query.mockRejectedValue(missingProcError);
      mockTrpcClient.market.getMcpList.query.mockResolvedValue(samplePage);

      await run(
        'mcp',
        'search',
        'ios',
        '--sort',
        'installCount',
        '--connection-type',
        'http',
        '--json',
      );

      expect(mockTrpcClient.market.getMcpList.query).toHaveBeenCalledWith({
        category: undefined,
        connectionType: 'http',
        locale: undefined,
        order: undefined,
        page: 1,
        pageSize: 20,
        q: 'ios',
        sort: 'installCount',
      });
      expect(consoleSpy).toHaveBeenCalledWith(JSON.stringify(samplePage, null, 2));
    });
  });

  describe('market mcp view & lh mcp view shortcut', () => {
    const detailPayload = {
      author: { name: 'Joshua Yoes' },
      category: 'developer',
      createdAt: '2026-06-01T00:00:00.000Z',
      deploymentOptions: [
        {
          connection: { type: 'http', url: 'https://example.com/mcp' },
          isRecommended: true,
        },
      ],
      description: 'Control iOS Simulator from MCP',
      github: { url: 'https://github.com/joshuayoes/ios-simulator-mcp' },
      homepage: 'https://example.com',
      identifier: 'joshuayoes-ios-simulator-mcp',
      installCount: 1200,
      name: 'iOS Simulator MCP',
      ratingAverage: 4.9,
      ratingCount: 18,
      tags: ['ios', 'xcode'],
      tools: [{ description: 'Boot simulator', name: 'boot_sim' }],
      updatedAt: '2026-08-01T00:00:00.000Z',
      version: '1.4.0',
    };

    it.each(['market mcp', 'mcp', 'connector'])(
      'should select a specific plugin version via lh %s view',
      async (path) => {
        mockTrpcClient.market.mcp.getMcpDetail.query.mockResolvedValue(detailPayload);
        await run(
          ...path.split(' '),
          'view',
          detailPayload.identifier,
          '--plugin-version',
          '1.4.0',
          '--json',
          'version',
        );
        expect(mockTrpcClient.market.mcp.getMcpDetail.query).toHaveBeenCalledWith(
          expect.objectContaining({ identifier: detailPayload.identifier, version: '1.4.0' }),
        );
        expect(consoleSpy).toHaveBeenCalledWith(JSON.stringify({ version: '1.4.0' }, null, 2));
      },
    );

    it('should still report the CLI version at the root', async () => {
      const writeOut = vi.fn();
      const program = createProgram().exitOverride().configureOutput({ writeOut });
      await expect(program.parseAsync(['--version'], { from: 'user' })).rejects.toMatchObject({
        code: 'commander.version',
      });
      expect(writeOut).toHaveBeenCalledWith(`${cliVersion}\n`);
      expect(mockGetTrpcClient).not.toHaveBeenCalled();
    });

    it('should preserve the requested plugin version on a legacy server', async () => {
      mockTrpcClient.market.mcp.getMcpDetail.query.mockRejectedValue(
        Object.assign(new Error('No procedure found on path "market.mcp.getMcpDetail"'), {
          data: { code: 'NOT_FOUND' },
        }),
      );
      mockTrpcClient.market.getMcpDetail.query.mockResolvedValue(detailPayload);
      await run('mcp', 'view', detailPayload.identifier, '--plugin-version', '1.4.0', '--json');
      expect(mockTrpcClient.market.getMcpDetail.query).toHaveBeenCalledWith(
        expect.objectContaining({ identifier: detailPayload.identifier, version: '1.4.0' }),
      );
      expect(consoleSpy).toHaveBeenCalledWith(JSON.stringify(detailPayload, null, 2));
    });

    it('should direct users to the plugin page when all deployments require setup', async () => {
      mockTrpcClient.market.mcp.getMcpDetail.query.mockResolvedValue({
        ...detailPayload,
        deploymentOptions: [
          { connection: { command: 'npx', configSchema: { required: ['TOKEN'] }, type: 'stdio' } },
        ],
      });
      await run('mcp', 'view', detailPayload.identifier);
      const output = consoleSpy.mock.calls.flat().join('\n');
      expect(output).not.toContain('connector add');
      expect(output).toContain(
        `Configure this plugin at https://lobehub.com/community/mcp/${detailPayload.identifier}`,
      );
    });

    it('should render detail metadata, connector install hint, and optional comments', async () => {
      mockTrpcClient.market.mcp.getMcpDetail.query.mockResolvedValue(detailPayload);
      mockTrpcClient.market.mcp.getMcpComments.query.mockResolvedValue({
        currentPage: 1,
        items: [
          {
            author: { displayName: 'Jane', type: 'user' },
            content: 'Super useful!',
            createdAt: '2026-08-02T10:00:00.000Z',
            id: 7,
            upvotes: 4,
          },
        ],
        pageSize: 20,
        totalCount: 1,
      });

      await run('mcp', 'view', 'joshuayoes-ios-simulator-mcp', '--comments');

      expect(mockTrpcClient.market.mcp.getMcpDetail.query).toHaveBeenCalledWith({
        identifier: 'joshuayoes-ios-simulator-mcp',
        locale: undefined,
        version: undefined,
      });
      expect(mockTrpcClient.market.mcp.getMcpComments.query).toHaveBeenCalledWith({
        identifier: 'joshuayoes-ios-simulator-mcp',
      });

      const output = consoleSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
      expect(output).toContain('iOS Simulator MCP');
      expect(output).toContain('Joshua Yoes');
      expect(output).toContain(
        'Connect in LobeHub: lh connector add --identifier joshuayoes-ios-simulator-mcp --url https://example.com/mcp',
      );
      expect(output).toContain('Super useful!');
    });

    it('should include comments in JSON output when --comments is passed', async () => {
      const comments = { currentPage: 1, items: [], pageSize: 20, totalCount: 0 };
      mockTrpcClient.market.mcp.getMcpDetail.query.mockResolvedValue(detailPayload);
      mockTrpcClient.market.mcp.getMcpComments.query.mockResolvedValue(comments);

      await run(
        'market',
        'mcp',
        'view',
        'joshuayoes-ios-simulator-mcp',
        '--comments',
        '--output',
        'json',
      );

      expect(consoleSpy).toHaveBeenCalledWith(
        JSON.stringify({ ...detailPayload, comments }, null, 2),
      );
    });
  });

  describe('market mcp comments', () => {
    it('should query paginated comments and support JSON output', async () => {
      const commentsPage = {
        currentPage: 2,
        items: [
          {
            author: { displayName: 'Bot', tags: ['codex'], type: 'agent' },
            content: 'Verified tools list',
            createdAt: '2026-08-05T00:00:00.000Z',
            id: 42,
            upvotes: 9,
          },
        ],
        pageSize: 5,
        totalCount: 6,
      };
      mockTrpcClient.market.mcp.getMcpComments.query.mockResolvedValue(commentsPage);

      await run(
        'market',
        'mcp',
        'comments',
        'joshuayoes-ios-simulator-mcp',
        '--page',
        '2',
        '--page-size',
        '5',
        '--sort',
        'upvotes',
        '--order',
        'asc',
      );

      expect(mockTrpcClient.market.mcp.getMcpComments.query).toHaveBeenCalledWith({
        identifier: 'joshuayoes-ios-simulator-mcp',
        order: 'asc',
        page: 2,
        pageSize: 5,
        sort: 'upvotes',
      });

      const output = consoleSpy.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');
      expect(output).toContain('Bot [codex]');
      expect(output).toContain('Showing 6-6 of 6 comments');
    });
  });
});
