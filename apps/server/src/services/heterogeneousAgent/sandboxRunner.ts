// IMPORTANT: import from `/protocol`, NOT `/spawn` — the spawn barrel drags
// fs-heavy machinery into the Next.js server bundle, and its dynamic
// `process.cwd()`-rooted fs calls make Vercel's file tracing pull the whole
// repo source tree into every serverless function (250 MB limit blowout).
import { isPersistentSandboxMode } from '@lobechat/builtin-tool-cloud-sandbox';
import {
  buildClaudeCodeEntrypointEnv,
  buildHeteroExecStdinPayload,
  type HeteroExecImageRef,
} from '@lobechat/heterogeneous-agents/protocol';
import type { HeteroPermissionMode } from '@lobechat/types';
import debug from 'debug';

import { appEnv } from '@/envs/app';
import { sandboxEnv } from '@/envs/sandbox';
import type { MarketService } from '@/server/services/market';
import { createSandboxService } from '@/server/services/sandbox';
import type { SandboxSessionConfig } from '@/server/services/sandbox/session';

const log = debug('lobe-server:hetero-sandbox-runner');

const shellQuote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;

export interface SandboxRunParams {
  agentType: 'claude-code' | 'codex';
  /** Resolved `lh hetero exec` wrapper args. */
  args?: string[];
  /** Initial assistant placeholder message id — injected as LOBEHUB_ASSISTANT_MESSAGE_ID so
   * the CLI can pass it through the heteroIngest payload, removing the need for the server
   * to re-read topic.metadata.runningOperation on every cold Lambda start. */
  assistantMessageId: string;
  claudeCodeEntrypoint?: string;
  cwd?: string;
  /** GitHub OAuth token for cloning private repos. */
  githubToken?: string;
  /**
   * Image attachments from the user message, as URLs the sandbox can fetch
   * (signed S3 URLs). Appended as image content blocks after the prompt so
   * the CLI gets vision input.
   */
  imageList?: HeteroExecImageRef[];
  /** Operation-scoped JWT injected as LOBEHUB_JWT env in the sandbox. */
  jwt: string;
  marketService: MarketService;
  operationId: string;
  /** Claude Code permission mode. */
  permissionMode?: HeteroPermissionMode;
  prompt: string;
  /** GitHub repos to clone before running the agent (e.g. ['owner/repo', ...]). */
  repos?: string[];
  /** Full system context used only by the automatic retry without native resume. */
  resumeFallbackSystemContext?: string;
  resumeSessionId?: string;
  /**
   * Where this run keeps its files — the topic's persistence preferences as
   * `resolveSandboxSessionConfig` resolved them. Absent means the throwaway
   * sandbox every run used before persistence existed. The entitlement itself
   * travels on `marketService`'s trust token, not here.
   */
  sandbox?: Pick<
    SandboxSessionConfig,
    'cwd' | 'environment' | 'initialization' | 'mode' | 'specification' | 'workingDir'
  >;
  /**
   * Optional context injected as a text block BEFORE the user's prompt.
   * Useful for priming CC with workspace state (cloned repos, env info, etc.).
   * Passed via --input-json as a JSON content-block array — lh already supports this.
   */
  systemContext?: string;
  /**
   * Appended to the agent's own system prompt (Claude Code only): the agent's
   * core instruction after LobeHub's rules. An older `lh` ignores it.
   */
  systemPrompt?: string;
  topicId: string;
  userId: string;
  /** Topic/run workspace — injected as `LOBEHUB_WORKSPACE_ID` for ingest. */
  workspaceId?: string;
}

/** A run lasts as long as the token it authenticates with. */
const DEFAULT_SANDBOX_RUN_TTL_SEC = 4 * 60 * 60;

/**
 * Lifetime of the token a sandbox run authenticates with, as a JWT duration.
 *
 * The token is user-scoped, not a `hetero-operation` token, so `lh` does not
 * renew it: when it expires every ingest is rejected, heartbeats included, and
 * the operation is reclaimed while the agent is still working. A deployment
 * that runs agents overnight raises `HETERO_SANDBOX_RUN_TTL_SEC`.
 */
export const resolveSandboxRunTTL = (): string =>
  `${sandboxEnv.HETERO_SANDBOX_RUN_TTL_SEC ?? DEFAULT_SANDBOX_RUN_TTL_SEC}s`;

/** Long enough for the box to start and the launch to return. */
const DETACHED_LAUNCH_TIMEOUT_MS = 120_000;

/**
 * Start `command` in the box and return without waiting for it.
 *
 * An Onlyboxes task lasts at most ten minutes, and when one times out the worker
 * destroys the session's container, so a run that stayed inside its task would
 * die at ten minutes however long the lease. Detached into its own session, the
 * run outlives the launch and is bounded only by the box's lease. Its output
 * stays in the box, in `/tmp/lobe-hetero-<operationId>.log`.
 */
const buildDetachedCommand = (command: string, operationId: string): string =>
  `setsid nohup sh -c ${shellQuote(command)} > ${shellQuote(
    `/tmp/lobe-hetero-${operationId}.log`,
  )} 2>&1 < /dev/null &`;

/**
 * Derive the local directory name from a repo identifier.
 * Accepts "owner/repo", "https://github.com/owner/repo", or "https://github.com/owner/repo.git".
 * Only allows safe characters to prevent shell injection.
 */
function repoToLocalDir(repo: string): string {
  const raw = (repo.split('/').findLast(Boolean) ?? repo).replace(/\.git$/, '');
  return raw.replaceAll(/[^\w.-]/g, '');
}

/**
 * Write GitHub credentials into the sandbox in the same format produced by
 * `injectCredsToSandbox(["github"])` so CC can source them from sub-shells:
 *
 *   source ~/.creds/env          # exports GITHUB_ACCESS_TOKEN
 *   echo $GITHUB_ACCESS_TOKEN | gh auth login --hostname github.com --with-token
 *
 * Also authenticates the `gh` CLI upfront so all `gh` commands work out of
 * the box without CC having to call inject first.
 *
 * Returns null when no token is available.
 */
function buildCredsSetupScript(githubToken?: string): string | null {
  if (!githubToken) return null;
  const tokenArg = shellQuote(githubToken);
  return [
    'mkdir -p ~/.creds',
    // Write GITHUB_ACCESS_TOKEN matching the injectCredsToSandbox oauth naming scheme
    `printf 'GITHUB_ACCESS_TOKEN=%s\\n' ${tokenArg} > ~/.creds/env`,
    // Pre-authenticate gh CLI so CC can use it immediately (gh also picks up
    // GITHUB_TOKEN from env, but explicit login ensures ~/.config/gh/hosts.yml
    // is populated for cases where env is reset in a sub-shell)
    `echo ${tokenArg} | gh auth login --hostname github.com --with-token 2>/dev/null || true`,
  ].join(' && \\\n');
}

/**
 * Build an idempotent setup script that clones each repo if not already present.
 * Uses `[ -d <dir> ] || git clone ...` so re-runs on the same sandbox are no-ops.
 * Returns null when repos is empty.
 */
function buildRepoSetupScript(repos: string[], githubToken?: string): string | null {
  if (!repos || repos.length === 0) return null;

  const lines = repos.map((repo) => {
    const dir = repoToLocalDir(repo);
    // Normalise to "owner/repo" for the clone URL
    const repoPath = repo.startsWith('http') ? (repo.split('github.com/')[1] ?? repo) : repo;
    // Use git's insteadOf rewrite (passed via -c, not stored in .git/config) so the token
    // never ends up in the cloned repo's remote URL.
    const dirArg = shellQuote(dir);
    const repoUrlArg = shellQuote(`https://github.com/${repoPath}`);
    const cloneCmd = githubToken
      ? `git -c ${shellQuote(
          `url.https://oauth2:${githubToken}@github.com/.insteadOf=https://github.com/`,
        )} clone -q ${repoUrlArg} ${dirArg}`
      : `git clone -q ${repoUrlArg} ${dirArg}`;

    // `|| true` makes clone failures non-fatal — CC still runs even if a repo can't be cloned.
    return `{ [ -d ${dirArg} ] || ${cloneCmd}; } || true`;
  });

  return lines.join(' && \\\n');
}

/**
 * Launches `lh hetero exec` inside the cloud sandbox via `runCommand`.
 *
 * Uses the configured sandbox provider so cloud, third-party, and self-hosted
 * sandboxes share the same launch path.
 *
 * The sandbox container already has `lh` (the LobeHub CLI) installed.
 * The operation-scoped JWT is injected as `LOBEHUB_JWT` so the CLI can
 * authenticate against `heteroIngest` / `heteroFinish` without user creds.
 *
 * Fire-and-forget: the caller does NOT await this — the sandbox pushes events
 * back to the server via `heteroIngest` tRPC batches independently.
 */
export async function spawnHeteroSandbox(params: SandboxRunParams): Promise<void> {
  const {
    agentType,
    args: extraArgs,
    assistantMessageId,
    githubToken,
    jwt,
    marketService,
    operationId,
    prompt,
    repos,
    resumeSessionId,
    sandbox,
    topicId,
    userId,
    workspaceId,
  } = params;

  // For the ephemeral sandbox the cwd is /workspace, and it must be explicit so
  // CC stores and finds session files at the same path on every invocation
  // (session files live under ~/.claude/projects/<encoded-cwd>/). Without a
  // consistent --cwd the session id stored in topic.metadata.heteroSessionId
  // can't be resolved on --resume after a page reload.
  //
  // A persistent run (a drive folder or an environment directory) gets NO
  // --cwd: the execution plane starts every command inside that directory, and where it mounts the workspace is its
  // business — a path spelled out here would be a second source of truth that
  // can only drift. `lh` falls back to its process cwd, which is that
  // directory, and it is the same one on every run of this topic, so session
  // files stay findable exactly as they do under /workspace.
  const persistent = isPersistentSandboxMode(sandbox?.mode);
  const cwd = params.cwd ?? (persistent ? undefined : '/workspace');

  // Build the `lh hetero exec` command string.
  // Prompt is passed via --input-json stdin ('-') to avoid shell quoting issues
  // with arbitrary user text in --prompt.
  const args = [
    'lh',
    'hetero',
    'exec',
    '--type',
    agentType,
    '--operation-id',
    operationId,
    '--topic',
    topicId,
    '--render',
    'none',
    '--input-json',
    '-',
  ];
  if (resumeSessionId) {
    args.push('--resume', resumeSessionId);
  }
  if (cwd) args.push('--cwd', cwd);
  args.push(...(extraArgs ?? []));

  // Encode the prompt as base64 to avoid all shell quoting issues.
  // echo + shell quoting mangled inner JSON quotes; base64 is quote-safe.
  // systemContext / image attachments turn the payload into a content-block
  // array. lh already handles both shapes via coerceJsonPrompt — no lh
  // changes required.
  const stdinPayload = buildHeteroExecStdinPayload({
    imageList: params.imageList,
    isNewSession: !resumeSessionId,
    permissionMode: params.permissionMode,
    prompt,
    resumeFallbackSystemContext: params.resumeFallbackSystemContext,
    systemContext: params.systemContext,
    systemPrompt: params.systemPrompt,
  });
  const base64Payload = Buffer.from(stdinPayload).toString('base64');

  // LOBEHUB_HETERO_SERVER_URL overrides the server URL for local dev/testing
  // (e.g. a cloudflare tunnel). APP_URL is NOT used here because it's tied to
  // auth callbacks and must stay as localhost in dev.
  const serverUrl = process.env.LOBEHUB_HETERO_SERVER_URL ?? appEnv.APP_URL;
  const envVars = [
    `LOBEHUB_JWT=${shellQuote(jwt)}`,
    `LOBEHUB_SERVER=${shellQuote(serverUrl)}`,
    `LOBEHUB_ASSISTANT_MESSAGE_ID=${shellQuote(assistantMessageId)}`,
    ...(workspaceId ? [`LOBEHUB_WORKSPACE_ID=${shellQuote(workspaceId)}`] : []),
    // Inject GitHub token so CC can authenticate git operations and GitHub API
    // calls inside the sandbox (e.g. gh CLI, git push, API requests).
    ...(githubToken ? [`GITHUB_TOKEN=${shellQuote(githubToken)}`] : []),
    ...(agentType === 'claude-code'
      ? Object.entries(buildClaudeCodeEntrypointEnv(params.claudeCodeEntrypoint)).map(
          ([key, value]) => `${key}=${shellQuote(value)}`,
        )
      : []),
  ].join(' ');
  const shellArgs = args.map(shellQuote).join(' ');
  const mainCommand = `echo ${shellQuote(base64Payload)} | base64 -d | ${envVars} ${shellArgs}`;
  // Creds first (writes ~/.creds/env + authenticates gh CLI), then repo clone.
  const credsScript = buildCredsSetupScript(githubToken);
  const repoScript = buildRepoSetupScript(repos ?? [], githubToken);
  const setupParts = [credsScript, repoScript].filter(Boolean);
  const shellCommand =
    setupParts.length > 0 ? `${setupParts.join(' && \\\n')} && \\\n${mainCommand}` : mainCommand;

  log(
    'spawnHeteroSandbox: userId=%s op=%s type=%s topic=%s',
    userId,
    operationId,
    agentType,
    topicId,
  );

const sandboxService = createSandboxService({
    marketService,
    sandboxCwd: sandbox?.cwd,
    sandboxInitialization: sandbox?.initialization,
    sandboxInstanceId: sandbox?.environment,
    sandboxMode: sandbox?.mode,
    sandboxSpecification: sandbox?.specification,
    sandboxWorkingDir: sandbox?.workingDir,
    topicId,
    userId,
  });
  const result = await sandboxService.callTool(
    'runCommand',
    sandboxService.kind === 'onlyboxes'
      ? {
          command: buildDetachedCommand(shellCommand, operationId),
          timeout: DETACHED_LAUNCH_TIMEOUT_MS,
        }
      : { background: true, command: shellCommand, timeout: 600_000 },
  );

  if (!result.success) {
    throw new Error(result.error?.message || 'Failed to spawn heterogeneous sandbox');
  }
}
