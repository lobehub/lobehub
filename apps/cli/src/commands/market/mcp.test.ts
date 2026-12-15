import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../../utils/logger';
import { registerConnectorCommand } from '../connector';
import { registerMarketCommand } from './index';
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

  function createProgram() {
    const program = new Command();
    program.exitOverride();
    registerMarketCommand(program);
    registerConnectorCommand(program);
    return program;
  }

  const run = (...args: string[]) => createProgram().parseAsync(['node', 'test', ...args]);

  describe('pure helpers', () => {
    it('should format compact counts and agent comment authors', () => {
      expect(formatCompactCount(42)).toBe('42');
      expect(formatCompactCount(1540)).toBe('1.5k');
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
      expect(rendered).toContain('2.3k');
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

    it('should fall back to legacy market.getMcpList when market.mcp procedure is missing on an older server', async () => {
      const missingProcError = Object.assign(
        new Error('No "query"-procedure on path "market.mcp.getMcpList"'),
        { data: { code: 'NOT_FOUND' } },
      );
      mockTrpcClient.market.mcp.getMcpList.query.mockRejectedValue(missingProcError);
      mockTrpcClient.market.getMcpList.query.mockResolvedValue(samplePage);

      await run('mcp', 'search', 'ios', '--sort', 'stars', '--json');

      expect(mockTrpcClient.market.getMcpList.query).toHaveBeenCalledWith({
        category: undefined,
        connectionType: undefined,
        locale: undefined,
        order: undefined,
        page: 1,
        pageSize: 20,
        q: 'ios',
        sort: undefined,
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
