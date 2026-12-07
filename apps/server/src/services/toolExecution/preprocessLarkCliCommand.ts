import debug from 'debug';

import type { FeishuCliAuth } from '@/server/services/connector/feishuCli';

import { buildCliShimCommand, shellSingleQuote } from './cliShim';

const log = debug('lobe-server:lark-cli-command');

/** Pinned so a CLI release cannot change what agents run without a LobeHub change. */
export const LARK_CLI_VERSION = '1.0.100';
export const LARK_CLI_PACKAGE = `@larksuite/cli@${LARK_CLI_VERSION}`;

/**
 * Where the sandbox image preinstalls the CLI (`npm install -g` at build time).
 * An absolute path, never `command -v lark-cli`: that would find this wrapper
 * itself, which sits first on `PATH`.
 */
export const LARK_CLI_PREINSTALLED_PATH = '/usr/local/bin/lark-cli';

/** Error surfaced when Feishu is connected but its authorization can no longer be used. */
export const LARK_CLI_REAUTHORIZE_MESSAGE =
  'Feishu authorization expired or was revoked. Ask the user to reconnect Feishu in Settings → Connectors, then retry.';

/**
 * `lark-cli` as a standalone word anywhere in the command, like `isLhCommand`:
 * a false positive costs one unused wrapper, a false negative an
 * unauthenticated CLI, so detection errs permissive.
 */
const LARK_CLI_COMMAND_PATTERN = /(?<![\w./~-])lark-cli(?![\w./-])/;

export const isLarkCliCommand = (command: string): boolean =>
  LARK_CLI_COMMAND_PATTERN.test(command);

const LARK_CLI_SHIM_DIR_VAR = '__lobehub_lark_cli_bin';
const LARK_CLI_SHIM_EOF = '__LOBEHUB_LARK_CLI_SHIM__';

/**
 * How long the wrapper may outlive the command for background jobs. The token
 * it carries is refreshed at least 5 minutes before it expires, so it stays
 * valid at least this long.
 */
const LARK_CLI_WRAPPER_MAX_SECONDS = 5 * 60;

export interface PreprocessLarkCliResult {
  command: string;
  error?: string;
}

/**
 * Give a sandbox command that calls `lark-cli` the user's Feishu credentials.
 *
 * Writes a per-command `lark-cli` wrapper onto `PATH` (see `cliShim.ts`) that
 * runs the pinned CLI as the user: the app id and a fresh user access token
 * are assignment-prefixed inside the wrapper, never exported to the command,
 * and the app secret never enters the sandbox (the server refreshes tokens).
 *
 * Commands that do not mention `lark-cli`, users who have not connected
 * Feishu, and Agent Share visitor runs pass through unchanged: the sandbox
 * then has no Feishu credentials and `lark-cli` reports that itself.
 */
export const preprocessLarkCliCommand = async (
  command: string,
  options: {
    /** Test seam: where the preinstalled CLI lives. */
    preinstalledPath?: string;
    /** Resolves the caller's Feishu credentials; see `resolveFeishuCliAuth`. */
    resolveAuth: () => Promise<FeishuCliAuth | null | undefined>;
    /**
     * A share visitor's run executes as the creator: handing the creator's
     * Feishu token to a shell the visitor controls would leak their account.
     */
    shareVisitorBlocked?: boolean;
  },
): Promise<PreprocessLarkCliResult> => {
  if (!isLarkCliCommand(command)) return { command };

  // Never resolve the creator's credentials for a visitor: their command runs
  // unchanged, so any `lark-cli` in it meets an unauthenticated CLI.
  if (options.shareVisitorBlocked) {
    log('Skipped Feishu credentials for an Agent Share visitor run');
    return { command };
  }

  let auth: FeishuCliAuth | null | undefined;
  try {
    auth = await options.resolveAuth();
  } catch (error) {
    log('Failed to resolve Feishu credentials: %O', error);
    auth = null;
  }

  if (auth === undefined) return { command };
  if (auth === null) return { command, error: LARK_CLI_REAUTHORIZE_MESSAGE };

  const preinstalled = options.preinstalledPath ?? LARK_CLI_PREINSTALLED_PATH;
  const envAssignments = [
    `LARKSUITE_CLI_APP_ID=${shellSingleQuote(auth.appId)}`,
    `LARKSUITE_CLI_BRAND=${shellSingleQuote(auth.brand)}`,
    `LARKSUITE_CLI_USER_ACCESS_TOKEN=${shellSingleQuote(auth.accessToken)}`,
    // The connector only ever holds a user token: never fall back to bot identity.
    `LARKSUITE_CLI_DEFAULT_AS=user`,
    `LARKSUITE_CLI_STRICT_MODE=user`,
  ].join(' ');

  return {
    command: buildCliShimCommand({
      command,
      dirVar: LARK_CLI_SHIM_DIR_VAR,
      eofMarker: LARK_CLI_SHIM_EOF,
      failureMessage: 'lark-cli: could not set up Feishu credentials',
      // `lark-cli` is not a valid POSIX function name (dash rejects it): rely on PATH.
      maxWrapperSeconds: LARK_CLI_WRAPPER_MAX_SECONDS,
      name: 'lark-cli',
      // The preinstalled binary when it is the pinned version: no download and
      // no registry request. Otherwise (an older image, another provider) npx,
      // which cannot reuse the image's install because the sandbox's npm
      // global prefix differs from the one it was built into.
      wrapperBody: [
        `if [ -x ${shellSingleQuote(preinstalled)} ] && ${shellSingleQuote(preinstalled)} --version 2>/dev/null | grep -q '${LARK_CLI_VERSION.replaceAll('.', String.raw`\.`)}$'; then`,
        `  ${envAssignments} exec ${shellSingleQuote(preinstalled)} "$@"`,
        'fi',
        `${envAssignments} exec npx -y ${LARK_CLI_PACKAGE} "$@"`,
      ].join('\n'),
    }),
  };
};
