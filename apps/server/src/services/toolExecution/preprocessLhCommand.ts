import { OFFICIAL_URL } from '@lobechat/const';
import debug from 'debug';

import { appEnv } from '@/envs/app';
import { signHeteroOperationJWT, signUserJWT } from '@/libs/trpc/utils/internalJwt';
import { isDev } from '@/utils/env';

import { buildCliShimCommand, shellSingleQuote } from './cliShim';

const log = debug('lobe-server:lh-command');

/** Error surfaced when an Agent Share visitor's sandbox command tries to invoke the `lh` CLI. */
export const SHARE_VISITOR_LH_BLOCKED_MESSAGE =
  'The LobeHub CLI is unavailable in shared conversations.';

export interface PreprocessResult {
  command: string;
  error?: string;
  isLhCommand: boolean;
  skipSkillLookup: boolean;
}

/**
 * `lh` as a standalone word anywhere in the command — not a path segment
 * (`./lh`, `/opt/lh`), a filename (`lh.js`) or part of a longer word
 * (`lhtest`).
 *
 * This used to require **shell command position**, which only covers an `lh`
 * the invoking shell resolves itself. Models just as often reach it through
 * another process — `timeout 60 lh …`, `bash -c '… lh …'`, `xargs lh`,
 * `subprocess.run(["lh", …])`, `execFileSync('lh', …)` — and every one of those
 * got no credentials, fell through to the sandbox's own unauthenticated `lh`
 * install, and failed with "No authentication found" mid-session.
 *
 * This decides whether to inject the shim, never whether to refuse a command:
 * a false positive costs one unused shim while a false negative costs a broken
 * `lh` invocation, so erring permissive is the right trade — e.g.
 * `echo 'use lh'` matches even though the `lh` is quoted text. Refusals use
 * the stricter {@link isDirectLhInvocation}.
 */
const LH_COMMAND_PATTERN = /(?<![\w./~-])lh(?![\w./-])/;

export const isLhCommand = (command: string): boolean => LH_COMMAND_PATTERN.test(command);

/**
 * `lh` in shell **command position**: at the start of the script or right after
 * a separator / opening construct (newline, `;`, `&`, `|`, `(`, `)`, backtick,
 * `{`, compound-command keywords), optionally behind `!` / `time` and inline
 * `VAR=value` assignments.
 *
 * Used where a match REFUSES the command (share-visitor runs), so it must not
 * fire on text that merely mentions `lh` — a harmless `echo 'use lh'` would be
 * rejected outright by {@link isLhCommand}.
 */
const LH_DIRECT_INVOCATION_PATTERN =
  /(?:^|[\n;&|()`{]|\b(?:do|then|else|if|elif|while|until)\b)[\t ]*(?:(?:!|\btime)[\t ]+)*(?:[A-Za-z_]\w*=(?:'[^']*'|"[^"]*"|[^\s'"&;|]*)[\t ]+)*lh(?=[\s;&|)]|$)/;

export const isDirectLhInvocation = (command: string): boolean =>
  LH_DIRECT_INVOCATION_PATTERN.test(command);

/**
 * Env overrides for a run executing ON THE USER'S DEVICE rather than in the
 * sandbox.
 *
 * A device shell has its own `lh` and its own stored credentials, so nothing
 * needs rewriting there — but without `LOBEHUB_WORKSPACE_ID` the CLI resolves
 * to personal scope, and a workspace agent asked to edit itself silently reads
 * and writes the wrong tenancy instead of failing.
 *
 * `LOBEHUB_OPERATION_ID` names the run the command belongs to, as every other
 * runtime already does. Without it the commands that act for the current run
 * cannot work on a device at all: `lh goal plan` / `lh goal report` refuse
 * outright ("Current manager operation ID required"), so a goal whose manager
 * runs on a device never leaves planning, and `lh doc`, `lh notify`,
 * `lh topic send` and `lh agent run` lose their attribution.
 *
 * Applied to EVERY command, deliberately not gated on `isLhCommand`. The device
 * merges this into the spawned process environment, so every descendant
 * inherits it — which is the only way to reach an `lh` the command invokes
 * indirectly: `bash -lc 'lh whoami'`, a shell script, a Makefile target, an npm
 * script. Command-position detection sees none of those, and unlike the sandbox
 * path there is nothing here worth gating: this mints no credential, it exports
 * non-secret ids that only the LobeHub CLI reads, so setting them on a command
 * that never calls `lh` costs nothing.
 *
 * `LOBEHUB_JWT` carries the run's own sign-in ({@link signDeviceRunJwt}), never
 * the caller's user token. Inside an agent run the CLI refuses the device's own
 * login and API key (on a shared workspace device they belong to whoever
 * enrolled it), so with the run id alone every `lh` call on a `lh connect`
 * device failed with "the run passed no LobeHub sign-in". The run token is the
 * same `caller:act` operation token a heterogeneous device run already gets: it
 * acts as the user who started the run, only in the run's workspace, only
 * within `HETERO_CALLER_SCOPES`, and stops working the moment the run ends, so
 * it is safe on another member's machine where a user token would not be.
 * Desktop still swaps in the app's own sign-in for the `lh` calls it routes
 * (`ShellCommandCtr`), so this mainly serves `lh connect` devices.
 */
export const buildDeviceLhEnv = ({
  jwt,
  operationId,
  workspaceId,
}: {
  /** The run's own sign-in from {@link signDeviceRunJwt}; omitted when none could be minted. */
  jwt?: string;
  operationId?: string;
  workspaceId?: string;
}): Record<string, string> | undefined => {
  const env: Record<string, string> = {
    ...(workspaceId && { LOBEHUB_WORKSPACE_ID: workspaceId }),
    ...(operationId && { LOBEHUB_OPERATION_ID: operationId }),
    ...(operationId && jwt && { LOBEHUB_JWT: jwt }),
  };

  return Object.keys(env).length > 0 ? env : undefined;
};

/**
 * The sign-in a device run's `lh` commands use: a `caller:act` operation token
 * bound to the run, its user and its workspace (see {@link buildDeviceLhEnv}).
 *
 * Never minted for a share visitor's run (the visitor is not a member who may
 * act in the workspace) or without a run id to bind it to. A signing failure
 * returns `undefined`: the command still runs, and `lh` explains the missing
 * sign-in itself, rather than the whole tool call failing.
 */
export const signDeviceRunJwt = async ({
  operationId,
  shareVisitor,
  userId,
  workspaceId,
}: {
  operationId?: string;
  shareVisitor?: boolean;
  userId?: string;
  workspaceId?: string;
}): Promise<string | undefined> => {
  if (shareVisitor || !operationId || !userId) return undefined;

  try {
    return await signHeteroOperationJWT({
      capabilities: ['caller:act'],
      operationId,
      userId,
      workspaceId,
    });
  } catch (error) {
    log('Failed to sign the device run token for operation %s: %O', operationId, error);
    return undefined;
  }
};

/** Shell variable holding the per-command directory the `lh` wrapper is written to. */
const LH_SHIM_DIR_VAR = '__lobehub_lh_bin';
const LH_SHIM_EOF = '__LOBEHUB_LH_SHIM__';

/**
 * Longest the watcher keeps the wrapper for background jobs: the lifetime of
 * the token it carries (`signUserJWT`'s default), after which it is inert.
 */
const LH_WRAPPER_MAX_SECONDS = 5 * 60;

/**
 * Detect and prepare `lh` CLI commands for execution in the cloud sandbox.
 *
 * Instead of rewriting every `lh` occurrence (which can only ever cover the
 * shell forms the regex happens to know), the command is left **byte-identical**
 * and a prelude writes an `lh` executable into a fresh directory at the front
 * of `PATH`:
 *
 * ```sh
 * __lobehub_lh_bin=$(mktemp -d) && trap 'rm -rf …' EXIT && … && cat > …/lh <<'…' && chmod 700 … && export PATH=…
 * #!/bin/sh
 * LOBEHUB_JWT='…' LOBEHUB_SERVER='…' LOBEHUB_WORKSPACE_ID='…' exec npx -y @lobehub/cli "$@"
 * …
 * (
 * <original command>
 * )
 * ```
 *
 * It has to be an executable on `PATH`, not a shell function: a function only
 * exists inside the shell that defined it, so `timeout 60 lh …`, `bash -c 'lh …'`,
 * `xargs lh` or a Python/Node subprocess — all of which exec `lh` as a program —
 * never saw it and ran the sandbox's own unauthenticated `lh` instead. `PATH`
 * is inherited by every descendant, so each of those forms resolves the same
 * credentialed wrapper, while the JWT is still emitted exactly once.
 *
 * The credentials are assignment-prefixed to `npx` INSIDE the wrapper rather
 * than `export`ed around the script. Exporting would put a full user auth token
 * in the environment of every command the model wrote, where any later `env`,
 * `echo $LOBEHUB_JWT`, `curl` or child process could read it. Only `PATH` is
 * exported; the token stays scoped to the `npx` process the wrapper execs.
 *
 * The sandbox session outlives the command, so the wrapper must not: the EXIT
 * trap deletes it once the script ends, and the command runs in a subshell so
 * its own `trap` or `exit` cannot skip that cleanup. A later command in the
 * same sandbox finds no token on disk. Jobs the command left in the background
 * (`nohup lh … &`, `(sleep 5; lh …) &`) may exec `lh` after the script ends, so
 * when there are any, a detached watcher removes the wrapper only once they
 * have all exited — without making the command itself wait for them. A job
 * detached further (`( lh … & )`, `disown`), or left behind by a command that
 * `exec`s another program (which replaces the subshell and skips its EXIT
 * trap; `exec` is a special builtin a function cannot intercept), is not
 * tracked and may lose the race. If the wrapper cannot be written, the script
 * exits before the command runs rather than letting `lh` fall through to an unauthenticated one.
 *
 * `LOBEHUB_WORKSPACE_ID` is what keeps a workspace run's CLI calls in the
 * workspace: without it the CLI resolves to personal scope and a workspace
 * agent cannot even find itself.
 */
export const preprocessLhCommand = async (
  command: string,
  userId: string,
  workspaceId?: string,
  /**
   * Belt-and-braces guard: true when the caller is executing inside an Agent
   * Share visitor's run (`context.agentShareVisitor` set). The visitor's
   * shell command is model-supplied and the visitor fully controls it, so
   * minting `signUserJWT(userId)` here would hand them a JWT scoped to the
   * CREATOR's own account inside a shell they control.
   * `serverRuntimes/cloudSandbox.ts` already short-circuits before ever
   * reaching this function for a share-visitor `lh` command — this second
   * check exists so the refusal doesn't rely solely on that caller
   * remembering to keep re-checking it.
   */
  shareVisitorBlocked = false,
  /**
   * The run this command belongs to (`context.operationId`). Every other runtime
   * hands its process its own `LOBEHUB_OPERATION_ID`; without it here, an agent
   * running in the sandbox that reaches another agent through `lh agent run`
   * cannot be attributed as the sender, and the feature silently works only on
   * the device and heterogeneous runtimes.
   */
  operationId?: string,
): Promise<PreprocessResult> => {
  if (!isLhCommand(command)) {
    return { command, isLhCommand: false, skipSkillLookup: false };
  }

  if (shareVisitorBlocked) {
    // Never mint for a visitor. Only refuse an actual `lh` invocation: a
    // command that merely mentions `lh` runs unchanged, and any `lh` it reaches
    // indirectly just meets the sandbox's own unauthenticated install.
    if (!isDirectLhInvocation(command)) {
      return { command, isLhCommand: false, skipSkillLookup: false };
    }

    log('Refused lh command for Agent Share visitor run (user %s)', userId);
    return {
      command,
      error: SHARE_VISITOR_LH_BLOCKED_MESSAGE,
      isLhCommand: true,
      skipSkillLookup: true,
    };
  }

  try {
    const jwt = await signUserJWT(userId);

    const serverUrl = isDev ? OFFICIAL_URL : appEnv.APP_URL;

    const envAssignments = [
      `LOBEHUB_JWT=${shellSingleQuote(jwt)}`,
      `LOBEHUB_SERVER=${shellSingleQuote(serverUrl)}`,
      ...(workspaceId ? [`LOBEHUB_WORKSPACE_ID=${shellSingleQuote(workspaceId)}`] : []),
      ...(operationId ? [`LOBEHUB_OPERATION_ID=${shellSingleQuote(operationId)}`] : []),
    ].join(' ');

    const finalCommand = buildCliShimCommand({
      command,
      dirVar: LH_SHIM_DIR_VAR,
      eofMarker: LH_SHIM_EOF,
      failureMessage: 'lh: could not set up LobeHub CLI credentials',
      // Functions resolve before PATH, so an inline `PATH=… lh` still reaches
      // the wrapper; everything run as a program finds it on PATH instead.
      functionShim: true,
      maxWrapperSeconds: LH_WRAPPER_MAX_SECONDS,
      name: 'lh',
      wrapperBody: `${envAssignments} exec npx -y @lobehub/cli "$@"`,
    });

    log(
      'Intercepted lh command for user %s (workspace %s), shim injected',
      userId,
      workspaceId ?? 'personal',
    );

    return { command: finalCommand, isLhCommand: true, skipSkillLookup: true };
  } catch (error) {
    log('Failed to sign user JWT for lh command: %O', error);
    return {
      command,
      error: 'Failed to authenticate for CLI execution',
      isLhCommand: true,
      skipSkillLookup: true,
    };
  }
};
