import {
  getGithubPublishScopes,
  GITHUB_PRIVATE_REPO_SCOPE,
  GITHUB_PUBLISH_SCOPES,
  GITHUB_PUBLISHER_PROVIDER_ID,
} from '@lobechat/types/discover/mcpPublish';
import { pickTrimmedString, toRecord } from '@lobechat/utils/object';
import { type Command, InvalidArgumentError } from 'commander';
import pc from 'picocolors';

import { getPersonalTrpcClient } from '../../api/client';
import { CLI_PRIMARY_BIN } from '../../constants/identity';
import { confirm } from '../../utils/format';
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
const SCOPE_DELIMITER = /[\s,]+/;
const PUBLISH_SCOPE_SET = new Set<string>(GITHUB_PUBLISH_SCOPES);

const UNSUPPORTED_SERVER_MESSAGE =
  'This server does not support isolated GitHub publisher connections yet. Refusing to touch the shared GitHub Skill connection; please upgrade the server or retry after deployment.';

/** Shown when ownership verification fails: a private org/collaborator repository looks absent without `repo`. */
export const GITHUB_PRIVATE_REPO_HINT = `If the repository is a private org or collaborator repository, grant access with: ${CLI_PRIMARY_BIN} market github connect --private-repos`;

/** Broader GitHub scopes that already include a narrower one. */
const IMPLIED_BY: Record<string, readonly string[]> = {
  'read:org': ['admin:org', 'write:org'],
  'read:user': ['user'],
  'user:email': ['user'],
};

interface GithubConnectOptions extends MarketOutputOptions {
  force?: boolean;
  open?: boolean;
  privateRepos?: boolean;
  timeout?: string;
  yes?: boolean;
}

interface GithubDisconnectOptions extends MarketOutputOptions {
  yes?: boolean;
}

interface GithubConnectionMeta {
  lastAuthorizationId: string | null;
  scopes: string[];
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

/**
 * Split a scope string or array on both whitespace and commas and deduplicate.
 * Older Market servers returned GitHub's comma-separated scope string as a single
 * array element (`["gist,read:org,..."]`).
 */
export const normalizeGithubScopes = (scopes: unknown): string[] => {
  if (typeof scopes === 'string') {
    return [...new Set(scopes.split(SCOPE_DELIMITER).filter(Boolean))];
  }
  if (!Array.isArray(scopes)) return [];
  return [
    ...new Set(
      scopes
        .filter((entry): entry is string => typeof entry === 'string')
        .flatMap((entry) => entry.split(SCOPE_DELIMITER))
        .filter(Boolean),
    ),
  ];
};

const hasGithubScope = (granted: string[], scope: string): boolean =>
  granted.includes(scope) || (IMPLIED_BY[scope] ?? []).some((broader) => granted.includes(broader));

const sameScopeSet = (a: string[], b: string[]): boolean => {
  const left = new Set(a);
  const right = new Set(b);
  if (left.size !== right.size) return false;
  for (const scope of left) {
    if (!right.has(scope)) return false;
  }
  return true;
};

const extractGithubConnectionMeta = (status: unknown): GithubConnectionMeta => {
  const connection = toRecord(toRecord(status)?.connection);
  if (!connection) {
    return {
      lastAuthorizationId: null,
      scopes: [],
    };
  }

  return {
    lastAuthorizationId: pickTrimmedString(connection.lastAuthorizationId) ?? null,
    scopes: normalizeGithubScopes(connection.scopes),
  };
};

const supportsIsolatedPublisher = (status: unknown): boolean =>
  toRecord(status)?.supportsIsolatedPublisher === true;

const supportsScopedAuth = (status: unknown): boolean =>
  toRecord(status)?.supportsScopedAuth === true;

const stripGithubStatusMeta = <T>(status: T): unknown => {
  const record = toRecord(status);
  if (!record) return status;
  const {
    healthError: _healthError,
    healthy: _healthy,
    supportsIsolatedPublisher: _supportsIsolatedPublisher,
    supportsScopedAuth: _supportsScopedAuth,
    ...publicStatus
  } = record;
  return publicStatus;
};

const validateAuthorizeContract = (
  auth: unknown,
  expectedScopes: string[],
): { authorizationId: string; authorizeUrl: string } => {
  const record = toRecord(auth);
  const authorizeUrl = pickTrimmedString(record?.authorize_url);
  const authorizationId = pickTrimmedString(record?.authorization_id);
  const provider = pickTrimmedString(record?.provider);
  const returnedScopes = Array.isArray(record?.scopes)
    ? normalizeGithubScopes(record.scopes)
    : undefined;

  if (
    !authorizeUrl ||
    !authorizationId ||
    provider !== GITHUB_PUBLISHER_PROVIDER_ID ||
    !returnedScopes ||
    !sameScopeSet(returnedScopes, expectedScopes)
  ) {
    throw new Error(UNSUPPORTED_SERVER_MESSAGE);
  }

  return { authorizationId, authorizeUrl };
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
    .description('Manage isolated GitHub publisher connection for ownership verification');

  // ── connect ───────────────────────────────────────────

  addMarketOutputOptions(
    github
      .command('connect')
      .description(
        'Connect your personal GitHub account for LobeHub Market publishing (separate from Skills)',
      )
      .option(
        '--private-repos',
        'Also grant the `repo` scope (needed only to verify private org or collaborator repositories)',
      )
      .option(
        '--force',
        'Reconnect or switch GitHub account even if the existing publisher connection is healthy',
      )
      .option(
        '--yes',
        'Skip confirmation prompt when reconnecting changes the publisher connection scopes',
      )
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
      const jsonMode = isMarketJsonOutput(options);
      const writeNotice = jsonMode ? console.error : console.log;
      const scopes = getGithubPublishScopes(Boolean(options.privateRepos));

      const client = await getPersonalTrpcClient();
      const current = await client.market.mcp.getGithubStatus.query();

      if (!supportsIsolatedPublisher(current) || !supportsScopedAuth(current)) {
        throw new Error(UNSUPPORTED_SERVER_MESSAGE);
      }

      const beforeMeta = extractGithubConnectionMeta(current);
      const wasCovered = scopes.every((scope) => hasGithubScope(beforeMeta.scopes, scope));
      const username = extractGithubAccountName(current);

      if (current.connected && wasCovered && !options.force) {
        const checked = await client.market.mcp.getGithubStatus.query({ checkHealth: true });
        if (checked.healthy === false) {
          if (checked.healthError === 'HEALTH_CHECK_FAILED') {
            throw new Error(
              'Could not verify the existing GitHub publisher connection due to a temporary check error. Keeping the current connection unchanged; retry later or pass --force to reconnect anyway.',
            );
          }
          writeNotice(
            `Existing GitHub publisher connection is no longer valid${checked.healthError ? ` (${checked.healthError})` : ''}; reconnecting...`,
          );
        } else {
          if (jsonMode) {
            emitMarketJson(stripGithubStatusMeta(checked), options);
            return;
          }
          console.log(
            `${pc.green('✓')} GitHub publisher already connected${username ? ` as ${pc.bold(username)}` : ''}`,
          );
          console.log(
            `  To reconnect or switch accounts, run: ${CLI_PRIMARY_BIN} market github connect --force${options.privateRepos ? ' --private-repos' : ''}`,
          );
          return;
        }
      }

      if (current.connected) {
        const added = scopes.filter((scope) => !hasGithubScope(beforeMeta.scopes, scope));
        const dropped = beforeMeta.scopes.filter((scope) => !scopes.includes(scope));
        const changes: string[] = [];
        if (added.length > 0) {
          changes.push(`adds: ${added.join(', ')}`);
        }
        if (dropped.length > 0) {
          changes.push(`drops: ${dropped.join(', ')}`);
        }
        if (changes.length > 0) {
          writeNotice(
            `Reconnecting GitHub publisher${username ? ` (currently ${username})` : ''} ${changes.join('; ')}.`,
          );
          writeNotice(
            'This publisher connection is isolated from LobeHub GitHub Skills and workspace connections.',
          );
          if (added.includes(GITHUB_PRIVATE_REPO_SCOPE)) {
            writeNotice(
              "Note: GitHub's `repo` scope grants read/write access to public and private repositories your account can access.",
            );
          }
          if (!options.yes) {
            const confirmed = await confirm(
              `Continue updating the GitHub publisher connection${username ? ` for ${username}` : ''}?`,
            );
            if (!confirmed) {
              writeNotice('Cancelled.');
              return;
            }
          }
        }
      }

      const authResponse = await client.market.mcp.authorizeGithub.mutate({
        includePrivateRepos: Boolean(options.privateRepos),
      });

      // Verify provider, per-authorization completion marker, and exact scopes
      // BEFORE printing or opening the browser URL (protects against mixed deploys).
      const { authorizationId: expectedAuthorizationId, authorizeUrl } = validateAuthorizeContract(
        authResponse,
        scopes,
      );

      writeNotice(`\nRequesting isolated GitHub publisher access: ${scopes.join(', ')}`);
      if (options.privateRepos) {
        writeNotice(
          "Note: GitHub's `repo` scope grants read/write access to public and private repositories your account can access. Only needed for private org/collaborator repositories.",
        );
      } else {
        writeNotice(
          'Private repositories are not included (personal-owned repositories do not need `repo`, except when moving a listing via `--repo` to a private target; use --private-repos for private org/collaborator repos or private move targets).',
        );
      }
      writeNotice('LobeHub GitHub Skill and workspace connections are not affected.');
      if (options.open !== false) {
        writeNotice('\nOpening browser for GitHub OAuth...');
      }
      writeNotice(`If your browser does not open, visit:\n  ${authorizeUrl}\n`);

      if (options.open !== false) {
        await openBrowser(authorizeUrl);
      }

      writeNotice('Waiting for GitHub authorization...');
      const deadline = Date.now() + timeoutSeconds * 1000;

      while (Date.now() < deadline) {
        await sleep(pollIntervalMs);

        let status: Awaited<ReturnType<typeof client.market.mcp.getGithubStatus.query>>;
        try {
          status = await client.market.mcp.getGithubStatus.query();
        } catch {
          // Ignore transient poll errors and keep waiting until deadline.
          continue;
        }

        if (!toRecord(status)?.connected) continue;
        const afterMeta = extractGithubConnectionMeta(status);
        if (afterMeta.lastAuthorizationId !== expectedAuthorizationId) continue;

        const missing = scopes.filter((scope) => !afterMeta.scopes.includes(scope));
        const extra = afterMeta.scopes.filter((scope) => !scopes.includes(scope));
        if (missing.length > 0 || extra.length > 0) {
          const details: string[] = [];
          if (missing.length > 0) details.push(`missing: ${missing.join(', ')}`);
          if (extra.length > 0) details.push(`unexpected: ${extra.join(', ')}`);
          throw new Error(
            `GitHub authorization completed with mismatched scopes (${details.join('; ')}; granted: ${afterMeta.scopes.length > 0 ? afterMeta.scopes.join(', ') : 'none'}).`,
          );
        }

        if (jsonMode) {
          emitMarketJson(stripGithubStatusMeta(status), options);
          return;
        }
        const connectedUsername = extractGithubAccountName(status);
        console.log(
          `\n${pc.green('✓')} GitHub publisher connected${connectedUsername ? ` as ${pc.bold(connectedUsername)}` : ''}`,
        );
        return;
      }

      log.error(`Timeout: GitHub authorization not detected after ${timeoutSeconds} seconds.`);
      log.error(`Please try again with \`${CLI_PRIMARY_BIN} market github connect\`.`);
      process.exit(1);
    } catch (error) {
      log.error(`GitHub connect failed: ${(error as Error)?.message ?? String(error)}`);
      process.exit(1);
    }
  });

  // ── status ────────────────────────────────────────────

  addMarketOutputOptions(
    github.command('status').description('Check isolated GitHub publisher connection status'),
  ).action(async (options: MarketOutputOptions) => {
    try {
      const client = await getPersonalTrpcClient();
      const status = await client.market.mcp.getGithubStatus.query();

      if (!supportsIsolatedPublisher(status)) {
        throw new Error(UNSUPPORTED_SERVER_MESSAGE);
      }

      if (isMarketJsonOutput(options)) {
        emitMarketJson(stripGithubStatusMeta(status), options);
        return;
      }

      if (status.connected) {
        const username = extractGithubAccountName(status);
        const meta = extractGithubConnectionMeta(status);
        console.log(
          `${pc.green('✓')} GitHub publisher connected${username ? ` as ${pc.bold(username)}` : ''} (isolated from Skills)`,
        );
        if (meta.scopes.length > 0) {
          console.log(`  Scopes: ${meta.scopes.join(', ')}`);
        }
      } else {
        console.log(
          `${pc.red('✗')} GitHub publisher not connected. Run \`${CLI_PRIMARY_BIN} market github connect\` to connect (does not affect GitHub Skills).`,
        );
      }
    } catch (error) {
      log.error(`Failed to check status: ${(error as Error)?.message ?? String(error)}`);
      process.exit(1);
    }
  });

  // ── disconnect ────────────────────────────────────────

  addMarketOutputOptions(
    github
      .command('disconnect')
      .description('Disconnect your isolated GitHub publisher connection (does not affect Skills)')
      .option('--yes', 'Skip confirmation prompt when the connection holds extra scopes'),
  ).action(async (options: GithubDisconnectOptions) => {
    try {
      const jsonMode = isMarketJsonOutput(options);
      const writeNotice = jsonMode ? console.error : console.log;
      const client = await getPersonalTrpcClient();

      // Always verify server support even when --yes is passed so disconnecting
      // can never revoke the shared Skill `github` connection on an older server.
      const current = await client.market.mcp.getGithubStatus.query();
      if (!supportsIsolatedPublisher(current)) {
        throw new Error(UNSUPPORTED_SERVER_MESSAGE);
      }

      if (!current.connected) {
        if (jsonMode) {
          emitMarketJson({ connected: false, revoked: 'none', success: true }, options);
          return;
        }
        console.log(
          'No GitHub publisher connection is linked (GitHub Skill connections are unaffected).',
        );
        return;
      }

      if (!options.yes) {
        const username = extractGithubAccountName(current);
        const meta = extractGithubConnectionMeta(current);
        const extraScopes = meta.scopes.filter((scope) => !PUBLISH_SCOPE_SET.has(scope));
        if (extraScopes.length > 0) {
          const confirmed = await confirm(
            `Disconnect GitHub publisher${username ? ` (${username})` : ''}? It includes extra scopes (${extraScopes.join(', ')}). GitHub Skill connections are unaffected.`,
          );
          if (!confirmed) {
            writeNotice('Cancelled.');
            return;
          }
        }
      }

      // Call the publisher-only procedure (absent on older servers) so a mixed-version
      // hop after `getGithubStatus` can never invoke legacy `revokeGithub` on Skill `github`.
      let result: Awaited<ReturnType<typeof client.market.mcp.revokeGithubPublisher.mutate>>;
      try {
        result = await client.market.mcp.revokeGithubPublisher.mutate();
      } catch (error) {
        const message = (error as Error)?.message ?? '';
        const code = toRecord(toRecord(error)?.data)?.code;
        if (code === 'NOT_FOUND' && /no procedure found/i.test(message)) {
          throw new Error(UNSUPPORTED_SERVER_MESSAGE, { cause: error });
        }
        throw error;
      }

      if (jsonMode) {
        emitMarketJson(result, options);
        return;
      }

      console.log(
        `${pc.green('✓')} GitHub publisher disconnected (GitHub Skill connections are unaffected)`,
      );
    } catch (error) {
      log.error(`Failed to disconnect: ${(error as Error)?.message ?? String(error)}`);
      process.exit(1);
    }
  });
}
