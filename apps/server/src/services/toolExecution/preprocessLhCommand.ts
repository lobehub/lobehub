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
 * A device shell has its own `lh`, so the command is not rewritten — but without `LOBEHUB_WORKSPACE_ID` the CLI resolves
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
 * script. Command-position detection sees none of those, so unlike the sandbox
 * path nothing here is gated on spotting `lh`: the ids are non-secret, and the
 * run token below is worth no more than the run already is — it stops working
 * when the run ends and acts only in the run's workspace.
 *
 * The caller's own user token is never sent: a workspace device belongs to
 * another member, and shipping a full user token onto their machine would be a
 * real credential leak. The device's stored login is no substitute either: the
 * run ids above mark the process as inside an agent run, and inside a run the
 * CLI uses only the run's own sign-in (a managed cloud device has no user login
 * at all). So the run gets its own sign-in instead — `runToken`, from
 * {@link signDeviceRunToken}: an operation token that acts as the caller only in
 * the run's workspace and only while the run lasts, the same token external
 * agents dispatched to a device already carry. `LOBEHUB_SERVER` travels with it
 * because the token is only valid against the server that signed it.
 *
 * The run's identity travels too — `LOBEHUB_TOPIC_ID`, `LOBEHUB_AGENT_ID`,
 * `LOBEHUB_DEVICE_ID`, `LOBEHUB_MODEL`, `LOBEHUB_PROVIDER` — so a tool the
 * command starts can tell it was started by this conversation's agent: e.g.
 * Artideck records the topic and agent to wake later with `lh agent run`, and
 * the model as the author. Each is set only when the run has it.
 */
export const buildDeviceLhEnv = ({
  agentId,
  deviceId,
  model,
  operationId,
  provider,
  runToken,
  topicId,
  workspaceId,
}: {
  agentId?: string;
  deviceId?: string;
  model?: string;
  operationId?: string;
  provider?: string;
  /** The run's own sign-in, from {@link signDeviceRunToken}. */
  runToken?: string;
  topicId?: string;
  workspaceId?: string;
}): Record<string, string> | undefined => {
  const env: Record<string, string> = {
    ...(runToken && { LOBEHUB_JWT: runToken, LOBEHUB_SERVER: resolveLhServerUrl() }),
    ...(workspaceId && { LOBEHUB_WORKSPACE_ID: workspaceId }),
    ...(operationId && { LOBEHUB_OPERATION_ID: operationId }),
    ...(topicId && { LOBEHUB_TOPIC_ID: topicId }),
    ...(agentId && { LOBEHUB_AGENT_ID: agentId }),
    ...(deviceId && { LOBEHUB_DEVICE_ID: deviceId }),
    ...(model && { LOBEHUB_MODEL: model }),
    ...(provider && { LOBEHUB_PROVIDER: provider }),
  };

  return Object.keys(env).length > 0 ? env : undefined;
};

/** The server a token minted here is valid against. */
export const resolveLhServerUrl = () => (isDev ? OFFICIAL_URL : appEnv.APP_URL);

/**
 * Longest a device command's run token lives. Every use also re-checks that the
 * operation is still running, so the token stops working when the run ends;
 * this only bounds a run that never ends.
 */
const DEVICE_RUN_TOKEN_TTL = '1h';

/**
 * Sign the run's own sign-in for a command a built-in agent runs on a device.
 *
 * `caller:act` is the capability device runs of external agents already hold:
 * `lh` acts as the user who started the run, limited to the run's workspace and
 * to the scopes a restricted key would have, and every request re-checks that
 * the operation is still running and the user still a member. `work:write` lets
 * `lh work create` attach what the run produced to its own reply, which the
 * server asks of every operation token. Bound to the device the command runs on.
 *
 * Returns `undefined` — no sign-in, the command still runs — for a share
 * visitor's run (a token acting as the creator inside a shell the visitor
 * drives) and when there is no operation to bind it to. A signing failure is
 * logged, not thrown: the command runs as before, and only `lh` reports the
 * missing sign-in.
 */
export const signDeviceRunToken = async ({
  channelPost,
  deviceId,
  operationId,
  shareVisitor,
  userId,
  workspaceId,
}: {
  /** Lets `lh channel list|post` act as the run's Agent; see `mayPostToChannels`. */
  channelPost?: boolean;
  deviceId?: string;
  operationId?: string;
  shareVisitor?: boolean;
  userId?: string;
  workspaceId?: string;
}): Promise<string | undefined> => {
  if (shareVisitor || !operationId || !userId) return undefined;

  try {
    return await signHeteroOperationJWT({
      capabilities: [
        'caller:act',
        ...(channelPost ? (['channel:post'] as const) : []),
        'work:write',
      ],
      deviceId,
      expiresIn: DEVICE_RUN_TOKEN_TTL,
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
 * Body of the `lh` wrapper: resolves an installable `@lobehub/cli`, then execs
 * it with the credentials.
 *
 * The CLI ships to npm several times a day, and right after a publish, while
 * npm is still processing it, the registry can list the new version as
 * `latest` before it serves its tarball. A bare `npx -y @lobehub/cli`
 * re-resolves `latest` on every call, even with an older copy in the npx
 * cache, so in that window every sandbox `lh` failed with
 * `npm error 404 … cli-<new version>.tgz`, which agents then reported as the
 * sandbox being pinned to an unpublished CLI.
 *
 * Resolving the binary (`command -v lh` under `npx --call`) is a separate step
 * from running it, so a failed install can fall back to the newest release
 * below `latest` without ever running the model's command twice. The resolved
 * path must be an installed package bin: the wrapper itself is on `PATH` too,
 * and resolving to it would recurse. npm's output is shown only when both
 * attempts fail; a fallback prints one line naming the skipped release. npm
 * gets neither the credentials nor stdin, so only the CLI receives the token,
 * and input piped into `lh` still reaches the CLI.
 *
 * Everything the fallback fetches gets a single short attempt. When the registry is
 * down, the first `npx` has already spent npm's whole retry schedule (about a
 * minute), and repeating it doubled the time to fail past the sandbox's default
 * 120 s command timeout, so the model saw a timeout instead of npm's error.
 */
const lhWrapperBody = (envAssignments: string) =>
  [
    'lh_log=$(mktemp) || exit 1',
    'lh_resolve() {',
    '  lh_spec=$1; shift',
    `  lh_bin=$(npx --yes --package="$lh_spec" "$@" --call 'command -v lh' 2>>"$lh_log" </dev/null) &&`,
    '    case $lh_bin in /*/node_modules/.bin/lh) [ -x "$lh_bin" ] ;; *) false ;; esac',
    '}',
    'if ! lh_resolve @lobehub/cli; then',
    '  if lh_latest=$(npm view @lobehub/cli version --fetch-retries=0 --fetch-timeout=10000 2>>"$lh_log" </dev/null) &&',
    '    lh_resolve "@lobehub/cli@<$lh_latest" --fetch-retries=0 --fetch-timeout=20000; then',
    '    echo "lh: @lobehub/cli@$lh_latest cannot be downloaded from npm yet; using the release before it" >&2',
    '  else',
    '    cat "$lh_log" >&2; rm -f "$lh_log"; exit 1',
    '  fi',
    'fi',
    'rm -f "$lh_log"',
    `${envAssignments} exec "$lh_bin" "$@"`,
  ].join('\n');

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
 * <resolve an installable @lobehub/cli into $lh_bin, see lhWrapperBody>
 * LOBEHUB_JWT='…' LOBEHUB_SERVER='…' LOBEHUB_WORKSPACE_ID='…' exec "$lh_bin" "$@"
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
 * The credentials are assignment-prefixed to the CLI INSIDE the wrapper rather
 * than `export`ed around the script. Exporting would put a full user auth token
 * in the environment of every command the model wrote, where any later `env`,
 * `echo $LOBEHUB_JWT`, `curl` or child process could read it. Only `PATH` is
 * exported; the token stays scoped to the CLI process the wrapper execs.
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
export interface PreprocessLhCommandOptions {
  /**
   * The agent executing this run (`context.agentId`), injected as
   * `LOBEHUB_AGENT_ID` so CLI commands like `lh task comment` can attribute
   * actions to the agent instead of refusing to post as the user.
   */
  agentId?: string;
  /** Lets `lh channel list|post` act as the run's Agent; see `mayPostToChannels`. */
  channelPost?: boolean;
  /**
   * The run this command belongs to (`context.operationId`). Every other runtime
   * hands its process its own `LOBEHUB_OPERATION_ID`; without it here, an agent
   * running in the sandbox that reaches another agent through `lh agent run`
   * cannot be attributed as the sender, and the feature silently works only on
   * the device and heterogeneous runtimes.
   */
  operationId?: string;
  /**
   * Belt-and-braces guard: true when the caller is executing inside an Agent
   * Share visitor's run (`context.agentShareVisitor` or
   * `context.answersSomeoneElse` set). The visitor's shell command is
   * model-supplied and the visitor fully controls it, so minting
   * `signUserJWT(userId)` here would hand them a JWT scoped to the CREATOR's
   * own account inside a shell they control.
   * `serverRuntimes/cloudSandbox.ts` already short-circuits before ever
   * reaching this function for a share-visitor `lh` command — this second
   * check exists so the refusal doesn't rely solely on that caller
   * remembering to keep re-checking it.
   */
  shareVisitorBlocked?: boolean;
  /**
   * The topic this run belongs to (`context.topicId`), injected as
   * `LOBEHUB_TOPIC_ID` so CLI commands can link comments and runs back to the
   * originating conversation.
   */
  topicId?: string;
  /**
   * Workspace scope (`LOBEHUB_WORKSPACE_ID`). Without it the CLI resolves to
   * personal scope and a workspace agent cannot find itself.
   */
  workspaceId?: string;
}

export const preprocessLhCommand = async (
  command: string,
  userId: string,
  options: PreprocessLhCommandOptions = {},
): Promise<PreprocessResult> => {
  const {
    agentId,
    channelPost,
    operationId,
    shareVisitorBlocked = false,
    topicId,
    workspaceId,
  } = options;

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
    const jwt =
      channelPost && operationId
        ? await signUserJWT(userId, undefined, { channelPostOperationId: operationId })
        : await signUserJWT(userId);

    const serverUrl = resolveLhServerUrl();

    const envAssignments = [
      `LOBEHUB_JWT=${shellSingleQuote(jwt)}`,
      `LOBEHUB_SERVER=${shellSingleQuote(serverUrl)}`,
      ...(workspaceId ? [`LOBEHUB_WORKSPACE_ID=${shellSingleQuote(workspaceId)}`] : []),
      ...(operationId ? [`LOBEHUB_OPERATION_ID=${shellSingleQuote(operationId)}`] : []),
      ...(agentId ? [`LOBEHUB_AGENT_ID=${shellSingleQuote(agentId)}`] : []),
      ...(topicId ? [`LOBEHUB_TOPIC_ID=${shellSingleQuote(topicId)}`] : []),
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
      wrapperBody: lhWrapperBody(envAssignments),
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
