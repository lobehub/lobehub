import { spawn } from 'node:child_process';

import {
  type AntigravityLoopbackRunSecret,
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
import { runCredentialSpawnEnv } from '@lobechat/device-control/run-credentials';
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
import {
  type AgentRunCredential,
  type CodexCollaborationMode,
  DEVICE_AGENT_CREDENTIAL_PROVIDERS,
  type HeteroBrainExecTarget,
  type HeteroBuiltinTools,
  type HeteroCallerTool,
  type HeteroHandToolsMode,
  type HeteroPermissionMode,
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
import {
  type LocalCredentialProxyHandle,
  RENEWABLE_PLACEHOLDER_LIFETIME_MS,
  startAntigravityOAuthLocalProxy,
  startClaudeOAuthLocalProxy,
  startCodexChatGPTLocalProxy,
} from './localCredentialProxy';
import { clearSessionDevice, resolveSessionKey, writeSessionDevice } from './sessionDevice';

export interface SpawnHeteroAgentRunParams {
  /** Sanitized agent-configured env vars (e.g. `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, user vars). */
  agentEnv?: Record<string, string>;
  agentId?: string;
  agentType: string;
  /** Resolved `lh hetero exec` wrapper args. */
  args?: string[];
  assistantMessageId?: string;
  /** Brain-Hand `lh device exec` target; pre-seeds `sessionDevice` for this topic. */
  brainExec?: HeteroBrainExecTarget;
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
  /** Gateway device ID of this host process (distinguishes cross-device Brain-Hand from same-device). */
  deviceId?: string;
  /**
   * Managed cloud device's live (auto-refreshed) JWT getter, kept inside `lh connect` for mid-run
   * loopback proxy token renewal and never passed into the spawned CLI's environment.
   */
  getManagedAuthToken?: () => string | undefined;
  /** Brain-Hand proxy mode: locks down local tools and mounts Hand MCP tools. */
  handTools?: HeteroHandToolsMode;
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
   * Credential the server sent for this run only (Claude Code, Codex,
   * Antigravity). It outranks an installed credential and account routing,
   * reaches the child through its env alone, and is never logged or saved to
   * the task registry.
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
/**
 * True for cross-device Brain-Hand (`device-exec`) dispatches: the Brain node
 * must keep its sanitized settings, credential store pin, and relay provider
 * config while isolating host-local skills, instructions, and MCP servers so
 * they never collide with the Hand device's own workspace. Same-device runs
 * keep host content untouched.
 */
const shouldIsolateHostContent = (params: SpawnHeteroAgentRunParams): boolean => {
  if (!params.brainExec) return false;
  if (
    params.brainExec.mode === 'local-system' &&
    params.deviceId &&
    params.brainExec.handDeviceId === params.deviceId
  ) {
    return false;
  }
  return true;
};

export function spawnHeteroAgentRun(
  params: SpawnHeteroAgentRunParams,
  logger?: SpawnHeteroAgentRunLogger,
): Promise<AgentRunAckResult> {
  // Only agents that accept an installed credential pay for the lookup.
  if (!(DEVICE_AGENT_CREDENTIAL_PROVIDERS as readonly string[]).includes(params.agentType)) {
    return spawnWithAccountRouting(params, logger);
  }

  // Precedence: a credential the server sent with this run, then one it
  // installed on this device, win over both the device's own login and Claude
  // Code account routing; an expired or unreadable one fails the run rather
  // than falling back to another login.
  const options = {
    isolateHostContent: shouldIsolateHostContent(params),
    rootDir: agentCredentialRootDir(),
  };
  return spawnWithCredentialResolution(params, options, logger);
}

/**
 * Start the loopback credential proxy a run's local-proxy credential asks for, and the
 * credential its CLI gets instead (pointing at the proxy, carrying only the run token).
 * `undefined` when the run carries no local-proxy credential for its agent.
 */
async function startRunLocalProxy(
  params: SpawnHeteroAgentRunParams,
): Promise<
  | { credential: AgentRunCredential; handle: LocalCredentialProxyHandle }
  | { reason: string }
  | undefined
> {
  const credential = params.runCredential;
  if (!credential || credential.provider !== params.agentType) return undefined;
  const proxyOptions = {
    ...(params.getManagedAuthToken ? { getManagedAuthToken: params.getManagedAuthToken } : {}),
    operationId: params.operationId,
    reportAuthToken: params.jwt,
    reportServerUrl: params.serverUrl,
  };
  try {
    if (
      credential.provider === 'claude-code' &&
      credential.secret.type === 'claude-oauth-local-proxy'
    ) {
      const handle = await startClaudeOAuthLocalProxy(credential.secret, proxyOptions);
      return {
        credential: {
          provider: 'claude-code',
          secret: {
            baseUrl: handle.baseUrl,
            expiresAt: credential.secret.expiresAt,
            token: handle.runToken,
            type: 'anthropic-relay',
          },
        },
        handle,
      };
    }
    if (credential.provider === 'codex' && credential.secret.type === 'codex-chatgpt-local-proxy') {
      const handle = await startCodexChatGPTLocalProxy(credential.secret, proxyOptions);
      return {
        credential: {
          provider: 'codex',
          secret: {
            baseUrl: handle.baseUrl,
            expiresAt: credential.secret.expiresAt,
            token: handle.runToken,
            type: 'openai-relay',
          },
        },
        handle,
      };
    }
    if (
      credential.provider === 'antigravity' &&
      credential.secret.type === 'antigravity-oauth-local-proxy'
    ) {
      const handle = await startAntigravityOAuthLocalProxy(credential.secret, proxyOptions);
      // When the loopback proxy renews the real Google access token mid-run, keep the
      // placeholder login's expiry past the initial ~1h window so `agy` never tries to
      // refresh the placeholder refresh token directly against Google. The proxy still
      // enforces the real access token's expiry and invalidates `runToken` on close.
      const expiresAt = handle.renewable
        ? new Date(
            Math.max(
              Date.parse(credential.secret.expiresAt),
              Date.now() + RENEWABLE_PLACEHOLDER_LIFETIME_MS,
            ),
          ).toISOString()
        : credential.secret.expiresAt;
      const loopback: AntigravityLoopbackRunSecret = {
        baseUrl: handle.baseUrl,
        ...(credential.secret.email ? { email: credential.secret.email } : {}),
        expiresAt,
        token: handle.runToken,
        type: 'antigravity-oauth-local-proxy',
      };
      return {
        // The loopback form carries the run token and the proxy URL, never the Google token.
        credential: { provider: 'antigravity', secret: loopback } as unknown as AgentRunCredential,
        handle,
      };
    }
  } catch (err) {
    return {
      reason: err instanceof Error ? err.message : 'Could not start local credential proxy.',
    };
  }
  return undefined;
}

async function spawnWithCredentialResolution(
  params: SpawnHeteroAgentRunParams,
  options: { isolateHostContent?: boolean; rootDir: string },
  logger?: SpawnHeteroAgentRunLogger,
): Promise<AgentRunAckResult> {
  let effectiveRunCredential = params.runCredential;
  let localProxy: LocalCredentialProxyHandle | undefined;

  const proxied = await startRunLocalProxy(params);
  if (proxied && 'reason' in proxied) {
    logger?.error?.(`hetero exec rejected (op=${params.operationId}): ${proxied.reason}`);
    return { reason: proxied.reason, status: 'rejected' };
  }
  if (proxied) {
    localProxy = proxied.handle;
    effectiveRunCredential = proxied.credential;
  }

  const cleanupProxy = localProxy ? () => void localProxy?.close() : undefined;

  try {
    const fromRun = await resolveRunCredentialSpawnEnv(
      params.agentType,
      effectiveRunCredential,
      options,
    );
    const credential =
      fromRun.kind === 'none'
        ? await resolveAgentCredentialSpawnEnv(params.agentType, options)
        : fromRun;

    if (credential.kind === 'none') {
      cleanupProxy?.();
      return spawnWithAccountRouting(params, logger);
    }
    if (credential.kind === 'reject') {
      cleanupProxy?.();
      logger?.error?.(`hetero exec rejected (op=${params.operationId}): ${credential.reason}`);
      return { reason: credential.reason, status: 'rejected' };
    }
    const source = params.runCredential?.provider === params.agentType ? 'run' : 'installed';
    logger?.info?.(
      `hetero exec uses the ${source} ${params.agentType} credential${localProxy ? ' (local proxy)' : ''} (op=${params.operationId})`,
    );
    return await startHeteroAgentRun(
      params,
      credential.env,
      logger,
      credential.unsetEnv,
      cleanupProxy,
    );
  } catch (err) {
    cleanupProxy?.();
    throw err;
  }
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
  if (!params.claudeAccountRouting) return startHeteroAgentRun(params, {}, logger);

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

function startHeteroAgentRun(
  params: SpawnHeteroAgentRunParams,
  accountEnv: Record<string, string>,
  logger?: SpawnHeteroAgentRunLogger,
  /** Inherited or agent-configured env keys that would outrank `accountEnv`'s credential. */
  unsetEnv: readonly string[] = [],
  /** Optional cleanup hook invoked when the child fails to spawn or exits. */
  onCleanup?: () => void,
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

  // Pre-seed this conversation's default remote device + cwd (+ opaque run-env
  // ticket, cleared whenever the new turn has none) for Brain-Hand `lh device exec`
  // runs so Turn-1 commands hit the user's selected Hand device directly.
  if (params.brainExec) {
    const sessionKey = resolveSessionKey({ LOBEHUB_TOPIC_ID: topicId });
    if (params.brainExec.mode === 'local-system' && params.brainExec.handDeviceId) {
      writeSessionDevice(
        params.brainExec.handDeviceId,
        {
          cwd:
            params.brainExec.handWorkingDirectory ??
            params.brainExec.handSystemInfo?.homePath ??
            '',
          envTicket: params.brainExec.handEnvTicket ?? '',
          workspaceId: params.brainExec.handDeviceWorkspaceId ?? '',
        },
        sessionKey,
      );
    } else {
      clearSessionDevice(sessionKey);
    }
  }

  // Keep `handEnvTicket` out of the `lh hetero exec` stdin payload: `lh device exec`
  // reads it from `sessionDevice` (mode 0600), and the Brain agent itself never needs it.
  const stdinBrainExec = params.brainExec
    ? (({ handEnvTicket: _handEnvTicket, ...rest }) => rest)(params.brainExec)
    : undefined;

  // systemContext / image attachments turn the payload into a content-block
  // array: context block first, then the user's prompt, then images — mirrors
  // the desktop path. `lh hetero exec` coerces both shapes via
  // coerceJsonPrompt.
  const stdinPayload = buildHeteroExecStdinPayload({
    brainExec: stdinBrainExec,
    builtinTools: params.builtinTools,
    callerTools: params.callerTools,
    collaborationMode: params.collaborationMode,
    denyToolPermissions: params.denyToolPermissions,
    handTools: params.handTools,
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
      onCleanup?.();
      logger?.error?.(`hetero exec spawn failed (op=${operationId}): ${err.message}`);
      settle({ reason: err.message, status: 'rejected' });
    });

    child.on('exit', (code, signal) => {
      onCleanup?.();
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
