import { spawn } from 'node:child_process';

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
  sanitizeDeviceAgentEnv,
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
  HeteroBuiltinTools,
  HeteroCallerTool,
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
import { runCredentialSpawnEnv } from './runCredentials';

export interface SpawnHeteroAgentRunParams {
  /** Sanitized agent-configured env vars (e.g. `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, user vars). */
  agentEnv?: Record<string, string>;
  agentId?: string;
  agentType: string;
  /** Resolved `lh hetero exec` wrapper args. */
  args?: string[];
  assistantMessageId?: string;
  builtinTools?: HeteroBuiltinTools;
  callerTools?: HeteroCallerTool[];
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
  /** See `AgentRunRequestMessage.denyToolPermissions`. */
  denyToolPermissions?: boolean;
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
  /** See `AgentRunRequestMessage.runtimePrompt`. */
  runtimePrompt?: 'none';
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
  // Only agents that accept an installed credential pay for the lookup.
  if (!acceptsCredential(params.agentType) && !params.claudeAccountRouting)
    return startHeteroAgentRun(params, {}, logger);

  return resolveSpawnLogin(params).then((login) => {
    if (login.kind === 'reject') {
      logger?.error?.(`hetero exec rejected (op=${params.operationId}): ${login.reason}`);
      return { reason: login.reason, status: 'rejected' as const };
    }
    if (login.source)
      logger?.info?.(
        `hetero exec uses the ${login.source} ${params.agentType} credential (op=${params.operationId})`,
      );
    return startHeteroAgentRun(params, login.env, logger, login.unsetEnv);
  });
}

const acceptsCredential = (agentType: string) =>
  agentType === 'claude-code' || agentType === 'codex';

export type SpawnLogin =
  | {
      env: Record<string, string>;
      kind: 'spawn';
      /** Where the credential in `env` came from, if there is one. */
      source?: 'installed' | 'run';
      /** Inherited env keys that would outrank the credential in `env`. */
      unsetEnv?: readonly string[];
    }
  | { kind: 'reject'; reason: string };

/** The login one agent run uses on this device. */
export async function resolveSpawnLogin(
  params: Pick<
    SpawnHeteroAgentRunParams,
    'agentType' | 'claudeAccountRouting' | 'codexAccountRouting' | 'runCredential'
  >,
): Promise<SpawnLogin> {
  const { agentType, claudeAccountRouting, codexAccountRouting, runCredential } = params;
  if (acceptsCredential(agentType)) {
    // Precedence: a credential the server sent with this run, then one it
    // installed on this device, win over both the device's own login and Claude
    // Code account routing; an expired or unreadable one fails the run rather
    // than falling back to another login.
    const options = { rootDir: agentCredentialRootDir() };
    const fromRun = await resolveRunCredentialSpawnEnv(agentType, runCredential, options);
    const credential =
      fromRun.kind === 'none' ? await resolveAgentCredentialSpawnEnv(agentType, options) : fromRun;
    if (credential.kind === 'reject') return credential;
    if (credential.kind === 'spawn')
      return { ...credential, source: runCredential?.provider === agentType ? 'run' : 'installed' };
  }

  const inheritedEnv = stripInheritedRunIdentity(process.env);
  if (agentType === 'codex' && codexAccountRouting) {
    // One Codex login per device: the routing confirms it or rejects the run.
    const check = await checkCodexAccountRouting(codexAccountRouting, {
      readIdentity: () => readDefaultCodexIdentity(inheritedEnv),
    });
    return check.kind === 'spawn' ? { ...check, env: {} } : check;
  }
  if (!claudeAccountRouting) return { env: {}, kind: 'spawn' };

  // A plain CLI device holds one Claude Code login (the one `claude` uses
  // here), so routing either confirms it or rejects a run pinned elsewhere.
  return resolveClaudeAccountSpawnEnv(claudeAccountRouting, {
    inheritedEnv,
    listLogins: () => listDefaultClaudeLogin(inheritedEnv),
  });
}

function startHeteroAgentRun(
  params: SpawnHeteroAgentRunParams,
  accountEnv: Record<string, string>,
  logger?: SpawnHeteroAgentRunLogger,
  /** Inherited or agent-configured env keys that would outrank `accountEnv`'s credential. */
  unsetEnv: readonly string[] = [],
): Promise<AgentRunAckResult> {
  const {
    agentType,
    assistantMessageId,
    args: extraArgs,
    cwd,
    imageList,
    jwt,
    operationId,
    prompt,
    resumeFallbackSystemContext,
    resumeSessionId,
    serverUrl,
    systemContext,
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

  // systemContext / image attachments turn the payload into a content-block
  // array: context block first, then the user's prompt, then images — mirrors
  // the desktop path. `lh hetero exec` coerces both shapes via
  // coerceJsonPrompt.
  const stdinPayload = buildHeteroExecStdinPayload({
    builtinTools: params.builtinTools,
    callerTools: params.callerTools,
    collaborationMode: params.collaborationMode,
    denyToolPermissions: params.denyToolPermissions,
    imageList,
    isNewSession: !resumeSessionId,
    permissionMode: params.permissionMode,
    prompt,
    resumeFallbackSystemContext,
    runtimePrompt: params.runtimePrompt,
    systemContext,
    systemPrompt: params.systemPrompt,
  });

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

    let pid: number | undefined;
    const child = spawn(process.execPath, [...process.execArgv, ...cliArgs], {
      cwd: spawnCwd,
      detached: true,
      env: {
        // Start-up compiles the whole CLI bundle; a code cache makes that a
        // read after the first run (see `compileCache.ts`). An explicit
        // NODE_COMPILE_CACHE in the device's env wins.
        NODE_COMPILE_CACHE: resolveCompileCacheDir(),
        ...childEnv,
        ...sanitizeDeviceAgentEnv(params.agentEnv, unsetEnv),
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
      registerAgentRun(operationId, child);
      // Register the child into the task registry so `cancelHeteroTask`
      // dispatched from the server can resolve it by operationId and signal
      // the whole process group. `detached: true` places the CLI in its own
      // group; the inherited-group env contract keeps its agent descendants
      // in that same group without affecting the connect daemon.
      pid = child.pid;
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
  });
}
