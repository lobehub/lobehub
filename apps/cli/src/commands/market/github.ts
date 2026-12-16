import { pickTrimmedString, toRecord } from '@lobechat/utils/object';
import { type Command, InvalidArgumentError } from 'commander';
import pc from 'picocolors';

import { getPersonalTrpcClient } from '../../api/client';
import { CLI_PRIMARY_BIN } from '../../constants/identity';
import { log } from '../../utils/logger';
import { openBrowser } from '../login';
import {
  addMarketOutputOptions,
  emitMarketJson,
  isMarketJsonOutput,
  type MarketOutputOptions,
} from './output';

const DEFAULT_POLL_INTERVAL_MS = 2000;
const DEFAULT_TIMEOUT_SECONDS = 300;

interface GithubConnectOptions extends MarketOutputOptions {
  open?: boolean;
  timeout?: string;
}

export interface GithubPollingDeps {
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const parseTimeoutSeconds = (value: string): number => {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new InvalidArgumentError('--timeout must be a positive integer (seconds).');
  }
  return parsed;
};

export const extractGithubAccountName = (status: unknown): string | undefined => {
  const record = toRecord(status);
  if (!record) return undefined;

  const connection = toRecord(record.connection);
  return (
    pickTrimmedString(connection?.providerUsername) ??
    pickTrimmedString(connection?.providerName) ??
    pickTrimmedString(record.username) ??
    pickTrimmedString(record.accountName)
  );
};

export function registerMarketGithubCommand(market: Command, deps: GithubPollingDeps = {}): void {
  const pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const sleep = deps.sleep ?? defaultSleep;

  const github = market
    .command('github')
    .description('Manage GitHub account connection for LobeHub Market ownership verification');

  // ── connect ───────────────────────────────────────────

  addMarketOutputOptions(
    github
      .command('connect')
      .description('Connect your personal GitHub account to LobeHub Market')
      .option('--no-open', 'Print the authorization URL without opening a browser')
      .option(
        '--timeout <seconds>',
        'Seconds to wait for GitHub authorization to complete',
        String(DEFAULT_TIMEOUT_SECONDS),
      ),
  ).action(async (options: GithubConnectOptions) => {
    try {
      const timeoutSeconds = parseTimeoutSeconds(
        options.timeout ?? String(DEFAULT_TIMEOUT_SECONDS),
      );
      const client = await getPersonalTrpcClient();
      const { authorize_url } = await client.market.mcp.authorizeGithub.mutate();

      const jsonMode = isMarketJsonOutput(options);
      const writeNotice = jsonMode ? console.error : console.log;

      if (options.open !== false) {
        writeNotice('\nOpening browser for GitHub OAuth...');
      }
      writeNotice(`If your browser does not open, visit:\n  ${authorize_url}\n`);

      if (options.open !== false) {
        await openBrowser(authorize_url);
      }

      writeNotice('Waiting for GitHub authorization...');
      const deadline = Date.now() + timeoutSeconds * 1000;

      while (Date.now() < deadline) {
        await sleep(pollIntervalMs);

        try {
          const status = await client.market.mcp.getGithubStatus.query();
          if (status.connected) {
            if (jsonMode) {
              emitMarketJson(status, options);
              return;
            }
            const username = extractGithubAccountName(status);
            console.log(
              `\n${pc.green('✓')} GitHub connected${username ? ` as ${pc.bold(username)}` : ''}`,
            );
            return;
          }
        } catch {
          // Ignore transient poll errors and keep waiting until deadline.
        }
      }

      log.error(`Timeout: GitHub connection not detected after ${timeoutSeconds} seconds.`);
      log.error(`Please try again with \`${CLI_PRIMARY_BIN} market github connect\`.`);
      process.exit(1);
    } catch (error) {
      log.error(`GitHub connect failed: ${(error as Error)?.message ?? String(error)}`);
      process.exit(1);
    }
  });

  // ── status ────────────────────────────────────────────

  addMarketOutputOptions(
    github.command('status').description('Check GitHub account connection status'),
  ).action(async (options: MarketOutputOptions) => {
    try {
      const client = await getPersonalTrpcClient();
      const status = await client.market.mcp.getGithubStatus.query();

      if (isMarketJsonOutput(options)) {
        emitMarketJson(status, options);
        return;
      }

      if (status.connected) {
        const username = extractGithubAccountName(status);
        console.log(
          `${pc.green('✓')} GitHub connected${username ? ` as ${pc.bold(username)}` : ''}`,
        );
      } else {
        console.log(
          `${pc.red('✗')} GitHub not connected. Run \`${CLI_PRIMARY_BIN} market github connect\` to connect.`,
        );
      }
    } catch (error) {
      log.error(`Failed to check status: ${(error as Error)?.message ?? String(error)}`);
      process.exit(1);
    }
  });

  // ── disconnect ────────────────────────────────────────

  addMarketOutputOptions(
    github.command('disconnect').description('Disconnect your GitHub account from LobeHub Market'),
  ).action(async (options: MarketOutputOptions) => {
    try {
      const client = await getPersonalTrpcClient();
      const result = await client.market.mcp.revokeGithub.mutate();

      if (isMarketJsonOutput(options)) {
        emitMarketJson(result, options);
        return;
      }

      console.log(`${pc.green('✓')} GitHub disconnected`);
    } catch (error) {
      log.error(`Failed to disconnect: ${(error as Error)?.message ?? String(error)}`);
      process.exit(1);
    }
  });
}
