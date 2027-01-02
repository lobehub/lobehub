import type { Command } from 'commander';
import pc from 'picocolors';

import { getPersonalTrpcClient } from '../../api/client';
import { CLI_PRIMARY_BIN } from '../../constants/identity';
import { confirm, printTable, truncate } from '../../utils/format';
import { log } from '../../utils/logger';
import { GITHUB_PRIVATE_REPO_HINT } from './github';
import {
  addMarketOutputOptions,
  emitMarketDataListJson,
  emitMarketJson,
  isMarketJsonOutput,
  type MarketOutputOptions,
} from './output';
import { type MarketPublishDeps, registerMarketMcpPublishCommands } from './publish';

interface ClaimOptions extends MarketOutputOptions {
  repo?: string;
}

interface DeleteOptions extends MarketOutputOptions {
  yes?: boolean;
}

const validateHttpUrl = (value: string, flagName: string): string => {
  const trimmed = value.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid ${flagName} "${value}". Expected an http or https URL.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Invalid ${flagName} "${value}". Expected an http or https URL.`);
  }
  return trimmed;
};

export function registerMarketMcpCommand(market: Command, deps?: MarketPublishDeps): void {
  const mcp = market.command('mcp').description('Manage your owned MCP plugins in LobeHub Market');

  registerMarketMcpPublishCommands(mcp, deps);

  // ── list ──────────────────────────────────────────────

  addMarketOutputOptions(
    mcp.command('list').alias('mine').description('List your owned MCP plugins in LobeHub Market'),
  ).action(async (options: MarketOutputOptions) => {
    try {
      const client = await getPersonalTrpcClient();
      // Keep the legacy list envelope independent of server capabilities.
      const {
        supportsManifestOverrides: _supportsManifestOverrides,
        supportsPublishing: _supportsPublishing,
        ...result
      } = await client.market.mcp.listOwnPlugins.query();

      if (isMarketJsonOutput(options)) {
        emitMarketDataListJson(result, options);
        return;
      }

      if (result.data.length === 0) {
        console.log(
          `No MCP plugins found. Use \`${CLI_PRIMARY_BIN} market mcp init\` + \`${CLI_PRIMARY_BIN} market mcp publish\` to list a new plugin, or \`${CLI_PRIMARY_BIN} market mcp claim <identifier>\` to claim an existing listing.`,
        );
        return;
      }

      const rows = result.data.map((item) => [
        truncate(item.identifier || '', 36),
        truncate(item.name || '-', 30),
        item.latestVersion || '-',
        item.status === 'published'
          ? pc.green(item.status)
          : item.status === 'unpublished'
            ? pc.yellow(item.status)
            : item.status || '-',
        item.isClaimed ? 'yes' : 'no',
        truncate((item.repositoryUrl || '-').replace(/^https?:\/\/github\.com\//i, ''), 36),
      ]);

      printTable(rows, ['IDENTIFIER', 'NAME', 'LATEST VERSION', 'STATUS', 'CLAIMED', 'REPOSITORY']);

      const diagnostics: string[] = [];
      for (const item of result.data) {
        if (
          item.enrichment &&
          (item.enrichment.status === 'failed' || item.enrichment.status === 'degraded')
        ) {
          const reason = item.enrichment.reason ? ` (${item.enrichment.reason})` : '';
          const detail = item.enrichment.error ? ` — ${item.enrichment.error}` : '';
          diagnostics.push(
            `${pc.yellow('!')} ${item.identifier}: enrichment ${item.enrichment.status}${reason}${detail}`,
          );
        }
        if (item.metadataRefresh?.status === 'failed') {
          const reason = item.metadataRefresh.reason ? ` (${item.metadataRefresh.reason})` : '';
          const detail = item.metadataRefresh.error ? ` — ${item.metadataRefresh.error}` : '';
          diagnostics.push(
            `${pc.yellow('!')} ${item.identifier}: refresh failed${reason}${detail}`,
          );
        }
      }
      if (diagnostics.length > 0) {
        console.log('');
        for (const line of diagnostics) console.log(line);
      }

      console.log(pc.dim(`\n${result.data.length} plugin(s)`));
    } catch (error) {
      log.error(`Failed to list MCP plugins: ${(error as Error)?.message ?? String(error)}`);
      process.exit(1);
    }
  });

  // ── claim ─────────────────────────────────────────────

  addMarketOutputOptions(
    mcp
      .command('claim <identifier>')
      .description('Claim ownership of an existing MCP plugin in LobeHub Market')
      .option(
        '--repo <gitUrl>',
        "The plugin's new GitHub repository, when its listed repository was deleted (same owner; you must own it or be an org admin)",
      ),
  ).action(async (identifier: string, options: ClaimOptions) => {
    try {
      const repositoryUrl = options.repo ? validateHttpUrl(options.repo, '--repo') : undefined;
      const client = await getPersonalTrpcClient();
      const result = await client.market.mcp.claimPlugin.mutate({
        identifier,
        repositoryUrl,
      });

      if (!result.success) {
        log.error(`Failed to claim MCP plugin "${identifier}"`);
        process.exit(1);
      }

      if (isMarketJsonOutput(options)) {
        emitMarketJson(
          {
            identifier,
            ...(repositoryUrl ? { repositoryUrl } : {}),
            ...result,
          },
          options,
        );
        return;
      }

      console.log(`${pc.green('✓')} Claimed ownership of MCP plugin ${pc.bold(identifier)}`);
      if (repositoryUrl) console.log(`  Repository moved to ${repositoryUrl}`);
    } catch (error) {
      log.error(`Claim failed: ${(error as Error)?.message ?? String(error)}`);
      console.error(
        '\nMake sure:\n' +
          '  1. The plugin exists in LobeHub Market\n' +
          `  2. Your GitHub account is connected (${CLI_PRIMARY_BIN} market github connect; use --force to switch accounts)\n` +
          "  3. You own, or have push access to, the plugin's GitHub repository\n" +
          '  4. If that repository was deleted or moved, pass the new one with --repo <gitUrl>\n' +
          `\n${GITHUB_PRIVATE_REPO_HINT}`,
      );
      process.exit(1);
    }
  });

  // ── unpublish ─────────────────────────────────────────

  addMarketOutputOptions(
    mcp
      .command('unpublish <identifier>')
      .description('Delist an owned MCP plugin from LobeHub Market'),
  ).action(async (identifier: string, options: MarketOutputOptions) => {
    try {
      const client = await getPersonalTrpcClient();
      const result = await client.market.mcp.updatePluginStatus.mutate({
        identifier,
        status: 'unpublished',
      });

      if (isMarketJsonOutput(options)) {
        emitMarketJson(result, options);
        return;
      }

      console.log(
        `${pc.green('✓')} MCP plugin ${pc.bold(identifier)} has been delisted (unpublished)`,
      );
    } catch (error) {
      log.error(`Unpublish failed: ${(error as Error)?.message ?? String(error)}`);
      process.exit(1);
    }
  });

  // ── republish ─────────────────────────────────────────

  addMarketOutputOptions(
    mcp
      .command('republish <identifier>')
      .description('Re-list a previously unpublished MCP plugin in LobeHub Market'),
  ).action(async (identifier: string, options: MarketOutputOptions) => {
    try {
      const client = await getPersonalTrpcClient();
      const result = await client.market.mcp.updatePluginStatus.mutate({
        identifier,
        status: 'published',
      });

      if (isMarketJsonOutput(options)) {
        emitMarketJson(result, options);
        return;
      }

      console.log(`${pc.green('✓')} MCP plugin ${pc.bold(identifier)} is now listed (published)`);
    } catch (error) {
      log.error(`Republish failed: ${(error as Error)?.message ?? String(error)}`);
      process.exit(1);
    }
  });

  // ── refresh ───────────────────────────────────────────

  addMarketOutputOptions(
    mcp
      .command('refresh <identifier>')
      .description(
        'Refresh README and GitHub metadata (license, stars) for an owned MCP plugin without altering author-configured fields',
      ),
  ).action(async (identifier: string, options: MarketOutputOptions) => {
    try {
      const client = await getPersonalTrpcClient();
      const result = await client.market.mcp.refreshPlugin.mutate({ identifier });

      if (isMarketJsonOutput(options)) {
        emitMarketJson(result, options);
        return;
      }

      const readmeSummary =
        result.readmeStatus === 'not_found' && result.hasReadme
          ? 'no README found in repository (kept existing)'
          : result.hasReadme
            ? 'README present'
            : 'no README found';
      const summaryParts = [
        result.updated ? 'updated' : 'already up to date',
        readmeSummary,
        ...(result.license ? [`license: ${result.license}`] : []),
        ...(result.stars !== null ? [`stars: ${result.stars}`] : []),
      ];
      console.log(
        `${pc.green('✓')} Refreshed ${pc.bold(`${result.identifier}@${result.version}`)} (${summaryParts.join(', ')})`,
      );
      console.log(`  Repository: ${result.repositoryUrl}`);
    } catch (error) {
      log.error(`Refresh failed: ${(error as Error)?.message ?? String(error)}`);
      process.exit(1);
    }
  });

  // ── delete ────────────────────────────────────────────

  addMarketOutputOptions(
    mcp
      .command('delete <identifier>')
      .description('Permanently delete an owned MCP plugin and all its versions')
      .option('--yes', 'Skip confirmation prompt'),
  ).action(async (identifier: string, options: DeleteOptions) => {
    try {
      if (!options.yes) {
        const confirmed = await confirm(
          `Are you sure you want to permanently delete MCP plugin "${identifier}"? This cannot be undone.`,
        );
        if (!confirmed) {
          console.log('Cancelled.');
          return;
        }
      }

      const client = await getPersonalTrpcClient();
      const result = await client.market.mcp.deletePlugin.mutate({ identifier });

      if (isMarketJsonOutput(options)) {
        emitMarketJson(result, options);
        return;
      }

      console.log(
        `${pc.green('✓')} MCP plugin ${pc.bold(identifier)} has been permanently deleted`,
      );
    } catch (error) {
      log.error(`Delete failed: ${(error as Error)?.message ?? String(error)}`);
      process.exit(1);
    }
  });
}
