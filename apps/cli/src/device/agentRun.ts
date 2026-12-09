import { type ChildProcess, spawn } from 'node:child_process';

import {
  resolveAgentCredentialSpawnEnv,
  resolveRunCredentialSpawnEnv,
} from '@lobechat/device-control/agent-credentials';
import {
  listDefaultClaudeLogin,
  resolveClaudeAccountSpawnEnv,
} from '@lobechat/device-control/claude-code-account-routing';
import {
  checkCodexAccountRouting,
  readDefaultCodexIdentity,
} from '@lobechat/device-control/codex-account-routing';
import { isLocalHeterogeneousType } from '@lobechat/heterogeneous-agents';
import {
  buildClaudeCodeEntrypointEnv,
  buildHeteroExecStdinPayload,
  HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV,
  type HeteroExecImageRef,
  stripInheritedRunIdentity,
} from '@lobechat/heterogeneous-agents/protocol';
import type {
  ClaudeCodeAccountRouting,
  SubscriptionAccountRouting,
} from '@lobechat/heterogeneous-agents/quota';
import { resolveHeteroSpawnCwd } from '@lobechat/heterogeneous-agents/workingDirectory';
import type {
  AgentRunCredential,
  CodexCollaborationMode,
  HeteroPermissionMode,
} from '@lobechat/types';

import { getTask, removeTask, saveTask } from '../daemon/taskRegistry';
import { resolveCompileCacheDir } from '../utils/compileCache';
import { agentCredentialRootDir } from './agentCredentials';
import {
  canSettleUnsettledAgentRunExit,
  isAgentRunStopRequested,
  notifyUnsettledAgentRunExit,
  registerAgentRun,
} from './agentRunRegistry';
import { claimPrewarmedAgentRun, rememberAgentRunLaunch } from './heteroPrewarm';
import { runCredentialSpawnEnv } from './runCredentials';

export interface SpawnHeteroAgentRunParams {
  agentId?: string;
  agentType: string;
  /** Resolved `lh hetero exec` wrapper args. */
  args?: string[];
  assistantMessageId?: string;
  /** Claude Code account the server routed this run to. */
  claudeAccountRouting?: ClaudeCodeAccountRouting;
  claudeCodeEntrypoint?: string;
  /** Codex account the server routed this run to (an account pool's pick). */
  codexAccountRouting?: SubscriptionAccountRouting;
  /** Codex Plan switch, forwarded in the input envelope. */
  collaborationMode?: CodexCollaborationMode;
  /** Credentials the run's requester allowed; in the child's env only, and masked in its output. */
  credentials?: Record<string, string>;
  cwd?: string;
  /** Image attachments (signed URLs) appended as image content blocks. */
  imageList?: HeteroExecImageRef[];
  jwt: string;
  operationId: string;
  /** Claude Code permission mode, forwarded in the input envelope. */
  permissionMode?: HeteroPermissionMode;
  prompt: string;
  /** System context used only by the automatic retry without native resume. */
  resumeFallbackSystemContext?: string;
  resumeSessionId?: string;
  /**
   * Credential the server sent for this run only (Claude Code). It outranks
   * an installed credential and account routing, reaches the child through
   * its env alone, and is never logged or saved to the task registry.
   */
  runCredential?: AgentRunCredential;
  serverUrl: string;
  systemContext?: string;
  /**
   * Appended to the agent's own system prompt (Claude Code only): the agent's
   * core instruction after LobeHub's rules. An older `lh` ignores it.
   */
  systemPrompt?: string;
  topicId: string;
  /** Topic/run workspace — forwarded as `LOBEHUB_WORKSPACE_ID` for ingest. */
  workspaceId?: string;
}

export interface AgentRunAckResult {
  reason?: string;
  status: 'accepted' | 'rejected';
}

interface SpawnHeteroAgentRunLogger {
  error?: (msg: string) => void;
  info?: (msg: string) => void;
}

/**
 * Spawn `lh hetero exec` for a gateway-dispatched agent run. Mirrors the
 * desktop app's `spawnLhHeteroExec`: the spawned CLI owns the full pipeline
 * (spawn -> adapt -> BatchIngester -> server ingest), so the connect daemon
 * needs no local stream handling — it only kicks off the process.
 *
 * Re-invokes the current CLI entry (`process.execPath` + `process.argv[1]`)
 * instead of relying on `lh` being on `PATH`, so it also works inside the
 * detached `lh connect --daemon` child where `PATH` may be minimal.
 *
 * Resolves only once the child's outcome is known: `accepted` on the `spawn`
 * event, `rejected` on an early wrapper-process `error`. A missing target cwd
 * is handled inside `lh hetero exec`, which can classify it and emit
 * `heteroFinish`; other wrapper spawn failures flow back as rejected dispatches.
 */
export function spawnHeteroAgentRun(
  params: SpawnHeteroAgentRunParams,
  logger?: SpawnHeteroAgentRunLogger,
): Promise<AgentRunAckResult> {
  rememberAgentRunLaunch(params);
  // Only agents that accept an installed credential pay for the lookup.
  if (params.agentType !== 'claude-code' && params.agentType !== 'codex') {
    return spawnWithAccountRouting(params, logger);
  }

  // Precedence: a credential the server sent with this run, then one it
  // installed on this device, win over both the device's own login and Claude
  // Code account routing; an expired or unreadable one fails the run rather
  // than falling back to another login.
  const options = { rootDir: agentCredentialRootDir() };
  return resolveRunCredentialSpawnEnv(params.agentType, params.runCredential, options)
    .then((fromRun) =>
      fromRun.kind === 'none' ? resolveAgentCredentialSpawnEnv(params.agentType, options) : fromRun,
    )
    .then((credential) => {
      if (credential.kind === 'none') return spawnWithAccountRouting(params, logger);
      if (credential.kind === 'reject') {
        logger?.error?.(`hetero exec rejected (op=${params.operationId}): ${credential.reason}`);
        return { reason: credential.reason, status: 'rejected' as const };
      }
      const source =
        params.runCredential && params.agentType === 'claude-code' ? 'run' : 'installed';
      logger?.info?.(
        `hetero exec uses the ${source} ${params.agentType} credential (op=${params.operationId})`,
      );
      return startHeteroAgentRun(params, credential.env, logger, credential.unsetEnv);
    });
}

function spawnWithAccountRouting(
  params: SpawnHeteroAgentRunParams,
  logger?: SpawnHeteroAgentRunLogger,
): Promise<AgentRunAckResult> {
  if (params.agentType === 'codex' && params.codexAccountRouting) {
    // One Codex login per device: the routing confirms it or rejects the run.
    const inheritedEnv = stripInheritedRunIdentity(process.env);
    return checkCodexAccountRouting(params.codexAccountRouting, {
      readIdentity: () => readDefaultCodexIdentity(inheritedEnv),
    }).then((check) => {
      if (check.kind === 'spawn') return startHeteroAgentRun(params, {}, logger, check.unsetEnv);
      logger?.error?.(`hetero exec rejected (op=${params.operationId}): ${check.reason}`);
      return { reason: check.reason, status: 'rejected' as const };
    });
  }
  if (!params.claudeAccountRouting) return claimOrStartHeteroAgentRun(params, logger);

  // A plain CLI device holds one Claude Code login (the one `claude` uses
  // here), so routing either confirms it or rejects a run pinned elsewhere.
  const inheritedEnv = stripInheritedRunIdentity(process.env);
  return resolveClaudeAccountSpawnEnv(params.claudeAccountRouting, {
    inheritedEnv,
    listLogins: () => listDefaultClaudeLogin(inheritedEnv),
  }).then((account) => {
    if (account.kind === 'spawn') return startHeteroAgentRun(params, account.env, logger);
    logger?.error?.(`hetero exec rejected (op=${params.operationId}): ${account.reason}`);
    return { reason: account.reason, status: 'rejected' as const };
  });
}

/**
 * Run on the device's own login: hand the run to a prewarmed Claude Code when
 * one matches (`heteroPrewarm.ts`), else spawn the wrapper cold. Only this
 * path claims: a credential or account routing is never prewarmed. Run
 * credentials go into the child's env at spawn, which a spare started before
 * the run cannot take, so a run carrying any starts cold.
 */
async function claimOrStartHeteroAgentRun(
  params: SpawnHeteroAgentRunParams,
  logger?: SpawnHeteroAgentRunLogger,
): Promise<AgentRunAckResult> {
  const hasRunCredentials = Object.keys(params.credentials ?? {}).length > 0;
  if (params.agentType === 'claude-code' && !hasRunCredentials) {
    const child = await claimPrewarmedAgentRun(params, JSON.parse(buildStdinPayload(params)));
    if (child) {
      logger?.info?.(`hetero exec claimed a prewarmed agent (op=${params.operationId})`);
      trackWrapperChild(child, params, logger);
      return { status: 'accepted' };
    }
  }
  return startHeteroAgentRun(params, {}, logger);
}

// systemContext / image attachments turn the payload into a content-block
// array: context block first, then the user's prompt, then images — mirrors
// the desktop path. `lh hetero exec` coerces both shapes via
// coerceJsonPrompt.
const buildStdinPayload = (params: SpawnHeteroAgentRunParams) =>
  buildHeteroExecStdinPayload({
    collaborationMode: params.collaborationMode,
    imageList: params.imageList,
    isNewSession: !params.resumeSessionId,
    permissionMode: params.permissionMode,
    prompt: params.prompt,
    resumeFallbackSystemContext: params.resumeFallbackSystemContext,
    systemContext: params.systemContext,
    systemPrompt: params.systemPrompt,
  });

/**
 * Track a started wrapper as this run's process: Stop finds it by operation id,
 * and its registry entry goes once its process group is gone.
 */
function trackWrapperChild(
  child: ChildProcess,
  params: Pick<SpawnHeteroAgentRunParams, 'agentType' | 'operationId' | 'topicId' | 'workspaceId'>,
  logger?: SpawnHeteroAgentRunLogger,
) {
  const { agentType, operationId, topicId, workspaceId } = params;
  registerAgentRun(operationId, child);
  // Register the child into the task registry so `cancelHeteroTask`
  // dispatched from the server can resolve it by operationId and signal
  // the whole process group. `detached: true` places the CLI in its own
  // group; the inherited-group env contract keeps its agent descendants
  // in that same group without affecting the connect daemon.
  const pid = child.pid;
  if (pid !== undefined) {
    saveTask({
      agentType,
      operationId,
      pid,
      startedAt: new Date().toISOString(),
      taskId: operationId,
      topicId,
      workspaceId,
    });
  }

  child.on('exit', (code, signal) => {
    // A wrapper killed outright (OOM, `kill -9`) never reports an end, and one
    // that caught SIGINT/SIGTERM itself (130/143) reports only `cancelled`,
    // which the server leaves running for whoever stopped it. Unless the
    // server asked for this stop, nobody did: keep the entry so the daemon
    // stops the run on the server like one a previous daemon left behind.
    // A daemon that cannot reach that path drops the entry as before, and so
    // does a remote-platform run, whose stop the server never confirms.
    const unsettled =
      canSettleUnsettledAgentRunExit() &&
      isLocalHeterogeneousType(agentType) &&
      !isAgentRunStopRequested(operationId) &&
      (signal !== null || code === 130 || code === 143);
    // Only remove the registry entry if the exiting PID still owns this
    // task — a newer run that reused the same operationId must not be
    // cleared by a stale exit event.
    const ownsEntry = pid !== undefined && getTask(operationId)?.pid === pid;
    if (pid !== undefined && ownsEntry && !unsettled) {
      // The wrapper can exit before a background tool. Keep its process-group
      // identity until cancellation can confirm all descendants have exited.
      let groupExited = process.platform === 'win32';
      if (!groupExited) {
        try {
          process.kill(-pid, 0);
        } catch (error) {
          groupExited = (error as NodeJS.ErrnoException).code === 'ESRCH';
        }
      }
      if (groupExited) removeTask(operationId);
    }
    logger?.info?.(`hetero exec exited (op=${operationId}) code=${code} signal=${signal}`);
    if (ownsEntry && unsettled) notifyUnsettledAgentRunExit();
  });
}

function startHeteroAgentRun(
  params: SpawnHeteroAgentRunParams,
  accountEnv: Record<string, string>,
  logger?: SpawnHeteroAgentRunLogger,
  /** Inherited env keys that would outrank `accountEnv`'s credential. */
  unsetEnv: readonly string[] = [],
): Promise<AgentRunAckResult> {
  const {
    agentType,
    assistantMessageId,
    args: extraArgs,
    cwd,
    jwt,
    operationId,
    resumeSessionId,
    serverUrl,
    topicId,
    workspaceId,
  } = params;
  const workDir = cwd ?? process.cwd();
  // A stale project path must not prevent the wrapper CLI from starting: the
  // inner spawnAgent preflight owns cwd classification and reports the
  // structured working_directory_not_found error through heteroFinish.
  const spawnCwd = resolveHeteroSpawnCwd(workDir);

  // Server-ingest mode (--topic + --operation-id): events are batch-POSTed to
  // the server, not rendered. `--input-json -` reads the prompt from stdin.
  const cliArgs = [
    process.argv[1],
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
    '--cwd',
    workDir,
    ...(resumeSessionId ? ['--resume', resumeSessionId] : []),
    ...(extraArgs ?? []),
  ];

  const stdinPayload = buildStdinPayload(params);

  // A connector can itself be started inside another agent run. Its ambient
  // identity (and JWT file) belongs to that ancestor, not this dispatched run.
  const childEnv = stripInheritedRunIdentity(process.env);
  for (const key of unsetEnv) delete childEnv[key];

  return new Promise<AgentRunAckResult>((resolve) => {
    let settled = false;
    const settle = (result: AgentRunAckResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const child = spawn(process.execPath, [...process.execArgv, ...cliArgs], {
      cwd: spawnCwd,
      detached: true,
      env: {
        // Start-up compiles the whole CLI bundle; a code cache makes that a
        // read after the first run (see `compileCache.ts`). An explicit
        // NODE_COMPILE_CACHE in the device's env wins.
        NODE_COMPILE_CACHE: resolveCompileCacheDir(),
        ...childEnv,
        ...runCredentialSpawnEnv(agentType, params.credentials, childEnv),
        ...(params.agentId ? { LOBEHUB_AGENT_ID: params.agentId } : {}),
        ...(assistantMessageId ? { LOBEHUB_ASSISTANT_MESSAGE_ID: assistantMessageId } : {}),
        [HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV]: '1',
        LOBEHUB_JWT: jwt,
        LOBEHUB_OPERATION_ID: operationId,
        LOBEHUB_SERVER: serverUrl,
        LOBEHUB_TOPIC_ID: topicId,
        ...(workspaceId ? { LOBEHUB_WORKSPACE_ID: workspaceId } : {}),
        ...accountEnv,
        ...(agentType === 'claude-code'
          ? buildClaudeCodeEntrypointEnv(params.claudeCodeEntrypoint)
          : {}),
      },
      stdio: ['pipe', 'inherit', 'inherit'],
      windowsHide: true,
    });

    child.once('spawn', () => {
      trackWrapperChild(child, params, logger);

      // Only safe to write stdin once the process actually started.
      try {
        child.stdin?.write(stdinPayload);
        child.stdin?.end();
      } catch (err) {
        logger?.error?.(
          `hetero exec stdin write failed (op=${operationId}): ${(err as Error).message}`,
        );
      }
      settle({ status: 'accepted' });
    });

    child.once('error', (err) => {
      logger?.error?.(`hetero exec spawn failed (op=${operationId}): ${err.message}`);
      settle({ reason: err.message, status: 'rejected' });
    });
  });
}
