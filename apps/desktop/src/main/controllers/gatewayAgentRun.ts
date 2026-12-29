import type { ChildProcess } from 'node:child_process';

import {
  type AgentCredentialSpawnEnv,
  defaultAgentCredentialRootDir,
  resolveAgentCredentialSpawnEnv,
  resolveRunCredentialSpawnEnv,
} from '@lobechat/device-control/agent-credentials';
import { resolveClaudeAccountSpawnEnv } from '@lobechat/device-control/claude-code-account-routing';
import {
  checkCodexAccountRouting,
  readDefaultCodexIdentity,
} from '@lobechat/device-control/codex-account-routing';
import { runCredentialSpawnEnv } from '@lobechat/device-control/run-credentials';
import type { AgentRunRequestMessage } from '@lobechat/device-gateway-client';
import {
  buildClaudeCodeEntrypointEnv,
  sanitizeDeviceAgentEnv,
} from '@lobechat/heterogeneous-agents/protocol';
import { DEVICE_AGENT_CREDENTIAL_PROVIDERS } from '@lobechat/types';
import { app as electronApp } from 'electron';

import { redeemRunCredentials } from './gatewayDeviceServerCalls';
import type { GatewayRunSettlement } from './gatewayRunSettlement';
import type HeterogeneousAgentCtr from './HeterogeneousAgentCtr';

export interface PlatformTaskEntry {
  agentId?: string;
  agentType: string;
  operationId: string;
  parentOperationId?: string;
  pid: number;
  topicId: string;
  /**
   * Workspace owning the dispatched topic (seeded by `runHeteroTask`), so the
   * exit-time cleanup notify scopes to the workspace agentNotify resolves it in.
   */
  workspaceId?: string;
}

export interface GatewayAgentRunDeps {
  /** Records each wrapper so a run its exit leaves open is stopped on the server. */
  gatewayRuns?: Pick<GatewayRunSettlement, 'exited' | 'spawned'>;
  /** The login of the person signed in to this app, which redeems the run's saved keys. */
  getAccessToken?: () => Promise<string | null | undefined>;
  getServerUrl: () => Promise<string | undefined>;
  heterogeneousAgentCtr: Pick<
    HeterogeneousAgentCtr,
    | 'getClaudeCodeInheritedRoutingEnv'
    | 'listClaudeCodeAccounts'
    | 'resolveClaudeCodeAccount'
    | 'spawnLhHeteroExec'
  >;
  /** Gateway-run processes by operationId, so `cancelHeteroTask` can kill them. */
  platformTasks: Map<string, PlatformTaskEntry>;
  /** The Codex login this desktop spawns with. Defaults to `$CODEX_HOME`, else `~/.codex`; tests inject it. */
  readCodexIdentity?: () => Promise<{ externalAccountId?: string } | null>;
  /** Redeems the run's `credentialTicket` for the saved keys its person allowed; tests inject it. */
  redeemRunCredentials?: typeof redeemRunCredentials;
  /**
   * The provider credential a server installed on this machine, as spawn env.
   * Defaults to the store `lh connect` shares; tests inject it.
   */
  resolveAgentCredential?: (agentType: string) => Promise<AgentCredentialSpawnEnv>;
  /**
   * The credential the server sent with this run, as spawn env (`none` when
   * it sent none or the agent does not take one). Tests inject it.
   */
  resolveRunCredential?: (
    agentType: string,
    runCredential: AgentRunRequestMessage['runCredential'],
  ) => Promise<AgentCredentialSpawnEnv>;
}

const credentialStore = () => {
  const homeDir = electronApp.getPath('home');
  return {
    homeDir,
    rootDir: defaultAgentCredentialRootDir(homeDir),
  };
};

const resolveInstalledCredential = (agentType: string) =>
  resolveAgentCredentialSpawnEnv(agentType, credentialStore());

const resolveRequestRunCredential = (
  agentType: string,
  runCredential: AgentRunRequestMessage['runCredential'],
) => resolveRunCredentialSpawnEnv(agentType, runCredential, credentialStore());

const NO_CREDENTIAL: AgentCredentialSpawnEnv = { kind: 'none' };

export interface GatewayAgentRunAck {
  reason?: string;
  status: 'accepted' | 'rejected';
}

/**
 * The Claude Code account the agent is routed to, as spawn env: its login on
 * this desktop (default, or a profile signed in from Manage accounts).
 */
const resolveClaudeAccountEnv = async (
  ctr: GatewayAgentRunDeps['heterogeneousAgentCtr'],
  request: AgentRunRequestMessage,
) =>
  resolveClaudeAccountSpawnEnv(request.claudeAccountRouting, {
    inheritedEnv: request.claudeAccountRouting
      ? await ctr.getClaudeCodeInheritedRoutingEnv().catch(() => ({}))
      : {},
    listLogins: () => ctr.listClaudeCodeAccounts(),
    prepareLogin: (externalAccountId) => ctr.resolveClaudeCodeAccount({ externalAccountId }),
  });

/**
 * Run a gateway-dispatched agent on this desktop by spawning the embedded
 * `lh hetero exec`, and acknowledge with the spawn outcome.
 */
export const executeGatewayAgentRun = async (
  request: AgentRunRequestMessage,
  deps: GatewayAgentRunDeps,
): Promise<GatewayAgentRunAck> => {
  const { heterogeneousAgentCtr, platformTasks } = deps;
  try {
    const serverUrl = await deps.getServerUrl();
    if (!serverUrl) {
      return { reason: 'Remote server URL not configured', status: 'rejected' };
    }

    // Keep the dispatched operation identity: channel history and other
    // operation-scoped APIs require it. The device's login authenticates the
    // gateway connection, not the run, and may belong to a different user.
    // An empty token would let the CLI fall back to its stored login instead.
    if (!request.jwt?.trim()) {
      return { reason: 'Missing operation token', status: 'rejected' };
    }

    // Same precedence as `lh connect`: a credential the server sent with this
    // run, then one it installed, wins over the desktop's own logins and
    // account routing; an expired or unreadable one rejects the run instead of
    // falling back to another login. The run credential never leaves memory
    // and the child's env. Only agents that accept a credential look one up.
    const fromRun = await (deps.resolveRunCredential ?? resolveRequestRunCredential)(
      request.agentType,
      request.runCredential,
    );
    const credential =
      fromRun.kind !== 'none'
        ? fromRun
        : (DEVICE_AGENT_CREDENTIAL_PROVIDERS as readonly string[]).includes(request.agentType)
          ? await (deps.resolveAgentCredential ?? resolveInstalledCredential)(request.agentType)
          : NO_CREDENTIAL;
    if (credential.kind === 'reject') return { reason: credential.reason, status: 'rejected' };

    const account =
      credential.kind === 'spawn'
        ? { env: credential.env, kind: 'spawn' as const }
        : request.agentType === 'codex'
          ? await checkCodexAccountRouting(request.codexAccountRouting, {
              readIdentity:
                deps.readCodexIdentity ?? (() => readDefaultCodexIdentity({ ...process.env })),
            }).then((check) =>
              check.kind === 'spawn'
                ? { env: {}, kind: 'spawn' as const, unsetEnv: check.unsetEnv }
                : check,
            )
          : await resolveClaudeAccountEnv(heterogeneousAgentCtr, request);
    if (account.kind === 'reject') return { reason: account.reason, status: 'rejected' };

    // A credential's own conflicts, or the API keys a pool-routed Codex run must
    // not use: neither the inherited env nor the agent's own env may supply them.
    const unsetEnv =
      credential.kind === 'spawn'
        ? credential.unsetEnv
        : 'unsetEnv' in account
          ? [...account.unsetEnv]
          : undefined;

    // Redeemed last, so a rejected run never fetches them. In the child's env only, over what this
    // machine or the agent sets under the same names.
    const { credentialTicket } = request;
    const token = credentialTicket
      ? await deps.getAccessToken?.().catch(() => undefined)
      : undefined;
    const credentials =
      credentialTicket && token
        ? await (deps.redeemRunCredentials ?? redeemRunCredentials)(credentialTicket, {
            serverUrl,
            token,
          }).catch(() => undefined)
        : undefined;

    // The embedded CLI handles spawn -> adapt -> BatchIngester ->
    // heteroIngest/heteroFinish -> server -> Gateway -> clients. Wait until
    // the process has actually spawned (or emitted an early error) before
    // acknowledging the server request.
    return await heterogeneousAgentCtr.spawnLhHeteroExec({
      accountEnv: {
        ...sanitizeDeviceAgentEnv(request.agentEnv, unsetEnv),
        ...runCredentialSpawnEnv(request.agentType, credentials, process.env),
        ...account.env,
        ...(request.agentType === 'claude-code'
          ? buildClaudeCodeEntrypointEnv(request.claudeCodeEntrypoint)
          : {}),
      },
      accountUnsetEnv: unsetEnv,
      agentId: request.agentId,
      agentType: request.agentType,
      assistantMessageId: request.assistantMessageId,
      args: request.args,
      builtinTools: request.builtinTools,
      callerTools: request.callerTools,
      claudeCodeEntrypoint: request.claudeCodeEntrypoint,
      coldOnly: Object.keys(credentials ?? {}).length > 0,
      collaborationMode: request.collaborationMode,
      cwd: request.cwd,
      denyToolPermissions: request.denyToolPermissions,
      imageList: request.imageList,
      jwt: request.jwt,
      operationId: request.operationId,
      permissionMode: request.permissionMode,
      prompt: request.prompt,
      resumeFallbackSystemContext: request.resumeFallbackSystemContext,
      resumeSessionId: request.resumeSessionId,
      runtimePrompt: request.runtimePrompt,
      serverUrl,
      systemContext: request.systemContext,
      systemPrompt: request.systemPrompt,
      topicId: request.topicId,
      // A credential or routed account is never prewarmed: only the desktop's own login is.
      usesCredential:
        credential.kind === 'spawn' ||
        !!request.claudeAccountRouting ||
        !!sanitizeDeviceAgentEnv(request.agentEnv, unsetEnv),
      workspaceId: request.ingestWorkspaceId ?? request.workspaceId,
      // Register the spawned CLI process so `cancelHeteroTask` (sent by the
      // server's `interruptTask` when the user clicks Stop) can find and kill
      // it by operationId. The entry is cleaned up on child exit below.
      onChildSpawned: (child: ChildProcess) => {
        const pid = child.pid;
        if (pid === undefined) return;
        const taskId = request.operationId;
        const entry = {
          agentType: request.agentType,
          operationId: request.operationId,
          pid,
          topicId: request.topicId,
          workspaceId: request.ingestWorkspaceId ?? request.workspaceId,
        };
        platformTasks.set(taskId, entry);
        deps.gatewayRuns?.spawned(entry);
        child.once('exit', (code, signal) => {
          // Only clear if this exit belongs to the current entry — a
          // superseding run for the same operationId may have already
          // replaced it.
          const current = platformTasks.get(taskId);
          if (current?.pid === pid) {
            platformTasks.delete(taskId);
          }
          deps.gatewayRuns?.exited(taskId, pid, code, signal);
        });
      },
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { reason, status: 'rejected' };
  }
};
