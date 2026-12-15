import { McpConnectionType, McpSorts } from '@lobechat/types';
import { doesMcpConfigRequireInput } from '@lobechat/utils/mcpEndpoint';
import { type Command, InvalidArgumentError, Option } from 'commander';
import pc from 'picocolors';

import { getTrpcClient, type TrpcClient } from '../../api/client';
import { CLI_PRIMARY_BIN } from '../../constants/identity';
import { isMissingProcedure } from '../../utils/error';
import { printTable, truncate } from '../../utils/format';
import { log } from '../../utils/logger';
import { resolveUrlBuilder } from '../resourceUrl';
import {
  addMarketOutputOptions,
  emitMarketJson,
  emitPaginatedMarketJson,
  isMarketJsonOutput,
  type MarketOutputOptions,
} from './output';

export const MCP_MARKET_SORTS = [
  'recommended',
  'createdAt',
  'installCount',
  'ratingAverage',
  'ratingCount',
  'commentCount',
  'updatedAt',
  'stars',
  'relevance',
  'isFeatured',
  'isValidated',
  'githubUpdateAt',
] as const;

export type McpMarketSort = (typeof MCP_MARKET_SORTS)[number];

const MCP_COMMENT_SORTS = ['createdAt', 'upvotes'] as const;
const SORT_ORDERS = ['asc', 'desc'] as const;
const CONNECTION_TYPES = ['http', 'sse', 'stdio'] as const;

interface McpSearchOptions extends MarketOutputOptions {
  category?: string;
  connectionType?: (typeof CONNECTION_TYPES)[number];
  limit?: string;
  locale?: string;
  order?: (typeof SORT_ORDERS)[number];
  page?: string;
  pageSize?: string;
  q?: string;
  sort?: McpMarketSort;
}

interface McpViewOptions extends MarketOutputOptions {
  comments?: boolean;
  locale?: string;
  pluginVersion?: string;
}

interface McpCommentsOptions extends MarketOutputOptions {
  limit?: string;
  order?: (typeof SORT_ORDERS)[number];
  page?: string;
  pageSize?: string;
  sort?: (typeof MCP_COMMENT_SORTS)[number];
}

interface CommentAuthor {
  displayName?: string | null;
  id?: number;
  identifier?: string;
  tags?: string[];
  type?: 'agent' | 'user';
}

interface DeploymentConnection {
  args?: string[];
  auth?: { type?: string };
  command?: string;
  configSchema?: unknown;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  type?: string;
  url?: string;
}

interface DeploymentOptionLike {
  connection?: DeploymentConnection;
  isRecommended?: boolean;
}

const parsePositiveInt = (value: string, flagName: string): number => {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new InvalidArgumentError(`${flagName} must be a positive integer.`);
  }
  return parsed;
};

export const formatCompactCount = (value: number | undefined | null): string => {
  const n = value ?? 0;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
};

export const formatCommentAuthor = (author: CommentAuthor | null | undefined): string => {
  const name = author?.displayName || `${author?.type || 'unknown'}#${author?.id || '?'}`;
  if (author?.type !== 'agent' || !author.tags || author.tags.length === 0) {
    return name;
  }
  return `${name} [${author.tags.join(', ')}]`;
};

const shellQuote = (value: string): string =>
  /^[\w./:=@%+-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * Build an actionable `lh connector add ...` command hint from a plugin's
 * declared deployment options. Returns `undefined` when no executable
 * connection config is declared (never guesses an npm package from identifier).
 */
export const buildConnectorInstallHint = (
  identifier: string,
  deploymentOptions?: DeploymentOptionLike[] | null,
): string | undefined => {
  if (!Array.isArray(deploymentOptions) || deploymentOptions.length === 0) return undefined;

  const ordered = [
    ...deploymentOptions.filter((opt) => opt?.isRecommended),
    ...deploymentOptions.filter((opt) => !opt?.isRecommended),
  ];

  for (const option of ordered) {
    const conn = option?.connection;
    if (!conn || doesMcpConfigRequireInput(conn.configSchema)) continue;

    // Never omit deployment credentials or copy their values into a shell command.
    if (Object.keys(conn.headers ?? {}).length || Object.keys(conn.env ?? {}).length) continue;
    const auth = conn.auth?.type ?? 'none';

    if ((conn.type === 'http' || conn.type === 'sse') && conn.url) {
      if (conn.url.includes('{{') || (auth !== 'none' && auth !== 'oauth2')) continue;
      const command = `${CLI_PRIMARY_BIN} connector add --identifier ${shellQuote(identifier)} --url ${shellQuote(conn.url)}`;
      return auth === 'oauth2' ? `${command} --auth oauth2` : command;
    }

    if (conn.type === 'stdio' && conn.command) {
      if (
        auth !== 'none' ||
        conn.command.includes('{{') ||
        conn.args?.some((arg) => arg.includes('{{'))
      )
        continue;
      const argFlags = (conn.args ?? []).map((arg) => `--stdio-arg ${shellQuote(arg)}`).join(' ');
      return [
        `${CLI_PRIMARY_BIN} connector add`,
        `--identifier ${shellQuote(identifier)}`,
        `--stdio-cmd ${shellQuote(conn.command)}`,
        ...(argFlags ? [argFlags] : []),
      ].join(' ');
    }
  }

  return undefined;
};

const renderCommentsTable = (comments: {
  currentPage: number;
  items: any[];
  pageSize: number;
  totalCount: number;
}) => {
  if (comments.items.length === 0) {
    console.log('No comments found.');
    return;
  }

  const rows = comments.items.map((item) => [
    String(item.id ?? ''),
    truncate(formatCommentAuthor(item.author), 24),
    truncate(String(item.content ?? ''), 80),
    String(item.upvotes ?? 0),
    item.createdAt ? new Date(item.createdAt).toISOString().slice(0, 10) : '-',
  ]);

  printTable(rows, ['ID', 'AUTHOR', 'COMMENT', 'UPVOTES', 'DATE']);

  const start = (comments.currentPage - 1) * comments.pageSize + 1;
  const end = start + comments.items.length - 1;
  console.log(pc.dim(`\nShowing ${start}-${end} of ${comments.totalCount} comments`));
};

async function fetchMcpListWithFallback(
  client: TrpcClient,
  input: {
    category?: string;
    connectionType?: 'http' | 'sse' | 'stdio';
    locale?: string;
    order?: 'asc' | 'desc';
    page: number;
    pageSize: number;
    q?: string;
    sort?: McpMarketSort;
  },
) {
  try {
    return await client.market.mcp.getMcpList.query(input);
  } catch (error) {
    if (!isMissingProcedure(error)) throw error;

    const connectionType = Object.values(McpConnectionType).find(
      (type) => type === input.connectionType,
    );
    const sort = Object.values(McpSorts).find((field) => field === input.sort);
    const unsupported = [];
    if (input.connectionType && !connectionType)
      unsupported.push(`--connection-type ${input.connectionType}`);
    if (input.sort && !sort) unsupported.push(`--sort ${input.sort}`);
    if (unsupported.length) {
      throw new Error(
        `This server does not support ${unsupported.join(' or ')}. Upgrade the LobeHub server or remove the unsupported options.`,
        { cause: error },
      );
    }

    return client.market.getMcpList.query({ ...input, connectionType, sort });
  }
}

async function fetchMcpDetailWithFallback(
  client: TrpcClient,
  input: { identifier: string; locale?: string; version?: string },
) {
  try {
    return await client.market.mcp.getMcpDetail.query(input);
  } catch (error) {
    if (!isMissingProcedure(error)) throw error;
    return await client.market.getMcpDetail.query(input);
  }
}

const configureMcpSearchSubcommand = (parent: Command, description: string) => {
  const cmd = parent
    .command('search [query]')
    .description(description)
    .option('--q <query>', 'Search query (alias for positional [query])')
    .option('-c, --category <category>', 'Filter by category (e.g. developer, productivity)')
    .addOption(
      new Option('--connection-type <type>', 'Filter by MCP connection type').choices(
        CONNECTION_TYPES,
      ),
    )
    .addOption(new Option('--sort <field>', 'Sort field').choices(MCP_MARKET_SORTS))
    .addOption(new Option('--order <order>', 'Sort order').choices(SORT_ORDERS))
    .option('--page <number>', 'Page number', '1')
    .option('-L, --page-size <number>', 'Items per page', '20')
    .addOption(new Option('--limit <number>', 'Alias for --page-size').hideHelp())
    .option('--locale <locale>', 'Locale for content (e.g. en-US, zh-CN)');

  return addMarketOutputOptions(cmd).action(
    async (queryArg: string | undefined, options: McpSearchOptions) => {
      try {
        const page = parsePositiveInt(options.page ?? '1', '--page');
        const pageSize = parsePositiveInt(options.limit ?? options.pageSize ?? '20', '--page-size');
        const q = (queryArg ?? options.q)?.trim() || undefined;

        const client = await getTrpcClient();
        const result = await fetchMcpListWithFallback(client, {
          category: options.category,
          connectionType: options.connectionType,
          locale: options.locale,
          order: options.order,
          page,
          pageSize,
          q,
          sort: options.sort,
        });

        if (isMarketJsonOutput(options)) {
          emitPaginatedMarketJson(result, options);
          return;
        }

        if (!result.items || result.items.length === 0) {
          console.log('No MCP plugins found.');
          return;
        }

        const rows = result.items.map((item: any) => [
          truncate(item.identifier || '', 32),
          truncate(item.name || '', 24),
          truncate(item.description || '', 64),
          item.ratingAverage ? `${Number(item.ratingAverage).toFixed(1)}/5` : '-',
          formatCompactCount(item.installCount),
        ]);

        printTable(rows, ['IDENTIFIER', 'NAME', 'DESCRIPTION', 'RATING', 'INSTALLS']);

        const currentPage = result.currentPage ?? page;
        const effectivePageSize = result.pageSize ?? pageSize;
        const start = (currentPage - 1) * effectivePageSize + 1;
        const end = start + result.items.length - 1;
        console.log(pc.dim(`\nShowing ${start}-${end} of ${result.totalCount} results`));
      } catch (error) {
        log.error(`Search failed: ${(error as Error)?.message ?? String(error)}`);
        process.exit(1);
      }
    },
  );
};

const configureMcpViewSubcommand = (parent: Command, description: string) => {
  const cmd = parent
    .command('view <identifier>')
    .description(description)
    .option('--plugin-version <version>', 'View a specific plugin version')
    .option('--locale <locale>', 'Locale for content (e.g. en-US, zh-CN)')
    .option('-c, --comments', 'Also show comments');

  return addMarketOutputOptions(cmd).action(async (identifier: string, options: McpViewOptions) => {
    try {
      const client = await getTrpcClient();
      const [detail, comments] = await Promise.all([
        fetchMcpDetailWithFallback(client, {
          identifier,
          locale: options.locale,
          version: options.pluginVersion,
        }),
        options.comments
          ? client.market.mcp.getMcpComments.query({ identifier })
          : Promise.resolve(undefined),
      ]);

      if (isMarketJsonOutput(options)) {
        const payload: Record<string, unknown> = { ...(detail as Record<string, unknown>) };
        if (comments) payload.comments = comments;
        emitMarketJson(payload, options);
        return;
      }

      const d = detail as any;
      console.log(pc.bold(d.name || identifier));
      if (d.description) console.log(d.description);
      console.log('');

      const toUrl = await resolveUrlBuilder(client);
      const communityUrl = toUrl(`/community/mcp/${encodeURIComponent(identifier)}`);

      const lines: [string, string][] = [];
      if (d.author?.name) lines.push(['Author', d.author.name]);
      lines.push(['Identifier', d.identifier || identifier], ['Version', d.version || 'N/A']);
      if (d.category) lines.push(['Category', d.category]);

      const ratingAvg = Number(d.ratingAverage ?? 0);
      lines.push(
        ['Rating', `★ ${ratingAvg.toFixed(1)}/5 (${d.ratingCount || 0} ratings)`],
        ['Installs', formatCompactCount(d.installCount)],
      );

      if (Array.isArray(d.tools)) lines.push(['Tools', String(d.tools.length)]);
      if (d.homepage) lines.push(['Homepage', d.homepage]);
      if (d.github?.url && d.github.url !== d.homepage) lines.push(['Repository', d.github.url]);
      if (communityUrl) lines.push(['Page', communityUrl]);
      if (Array.isArray(d.tags) && d.tags.length > 0) lines.push(['Tags', d.tags.join(', ')]);
      if (d.createdAt) lines.push(['Created', String(d.createdAt)]);
      if (d.updatedAt) lines.push(['Updated', String(d.updatedAt)]);

      const maxLabel = Math.max(...lines.map(([label]) => label.length));
      for (const [label, value] of lines) {
        console.log(`${pc.dim(label.padEnd(maxLabel + 2))}${value}`);
      }

      const installHint = buildConnectorInstallHint(identifier, d.deploymentOptions);
      if (installHint) {
        console.log('');
        console.log(pc.dim(`Connect in LobeHub: ${installHint}`));
      } else if (d.deploymentOptions?.length) {
        console.log('');
        console.log(
          pc.dim(
            communityUrl
              ? `Configure this plugin at ${communityUrl}`
              : 'Open the plugin in LobeHub Market to configure it.',
          ),
        );
      }

      if (comments) {
        console.log('');
        renderCommentsTable(comments);
      }
    } catch (error) {
      log.error(`View failed: ${(error as Error)?.message ?? String(error)}`);
      process.exit(1);
    }
  });
};

export function registerMarketMcpCommand(market: Command): void {
  const mcp = market
    .command('mcp')
    .description('Browse, evaluate, and publish MCP plugins in LobeHub Market');

  configureMcpSearchSubcommand(mcp, 'Search MCP plugins in LobeHub Market');
  configureMcpViewSubcommand(mcp, 'View detailed information about a Market MCP plugin');

  const commentsCmd = mcp
    .command('comments <identifier>')
    .description('List comments for a Market MCP plugin')
    .option('--page <number>', 'Page number', '1')
    .option('-L, --page-size <number>', 'Items per page', '20')
    .addOption(new Option('--limit <number>', 'Alias for --page-size').hideHelp())
    .addOption(
      new Option('--sort <field>', 'Sort field').choices(MCP_COMMENT_SORTS).default('createdAt'),
    )
    .addOption(new Option('--order <order>', 'Sort order').choices(SORT_ORDERS).default('desc'));

  addMarketOutputOptions(commentsCmd).action(
    async (identifier: string, options: McpCommentsOptions) => {
      try {
        const page = parsePositiveInt(options.page ?? '1', '--page');
        const pageSize = parsePositiveInt(options.limit ?? options.pageSize ?? '20', '--page-size');

        const client = await getTrpcClient();
        const result = await client.market.mcp.getMcpComments.query({
          identifier,
          order: options.order,
          page,
          pageSize,
          sort: options.sort,
        });

        if (isMarketJsonOutput(options)) {
          emitPaginatedMarketJson(result, options);
          return;
        }

        renderCommentsTable(result);
      } catch (error) {
        log.error(`Failed to list comments: ${(error as Error)?.message ?? String(error)}`);
        process.exit(1);
      }
    },
  );
}

/**
 * Mount non-conflicting read-only Market discovery shortcuts (`search`, `view`)
 * onto `lh connector` (alias `lh mcp`), bridging runtime connectors and Market.
 */
export function registerMarketMcpReadShortcuts(connector: Command): void {
  configureMcpSearchSubcommand(connector, 'Search MCP plugins in LobeHub Market');
  configureMcpViewSubcommand(connector, 'View detailed information about a Market MCP plugin');
}
