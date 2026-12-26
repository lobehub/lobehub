import {
  ClaudeLoginReporter,
  sampleClaudeLogins,
} from '@lobechat/device-control/claude-login-report';
import { CodexLoginReporter } from '@lobechat/device-control/codex-login-report';
import type {
  ClaudeCodeLocalAccount,
  ClaudeCodeQuotaSnapshot,
  CodexQuotaSnapshot,
} from '@lobechat/heterogeneous-agents/quota';

import type GatewayConnectionService from '@/services/gatewayConnectionSrv';

import { postLambdaMutation, requestWorktreeCleanupDrain } from './gatewayDeviceServerCalls';

interface ServerAuth {
  serverUrl: string;
  token: string;
}

/**
 * What the desktop does each time a gateway connection (the personal one or a
 * workspace share, each under its own device id) comes up:
 * - ask the server to run the worktree cleanups that waited for this device
 *   (topics archived or trashed while it was offline);
 * - report this machine's Codex login and every Claude Code login (one profile
 *   per account), so an account pool can route a run here and rank accounts on
 *   fresh readings, and keep reporting them while the app runs — whether or not
 *   a window is open;
 * - stop the runs a quit, update or crash ended without settling them, so their
 *   topics stop queueing follow-ups behind a process that is gone.
 *
 * All are best-effort: anything missed waits for the next connect (or, for the
 * cleanups, the renderer's drain on startup).
 */
export const createGatewayConnectedHandler = ({
  gateway,
  getServerAuth,
  logger,
  heterogeneousAgentCtr,
  registerWorkspaceSecretIdentity,
  sweepOrphanRuns,
}: {
  gateway: Pick<GatewayConnectionService, 'getStatus' | 'matchesDeviceId'>;
  /** `null` when the desktop is signed out of its server. */
  getServerAuth: () => Promise<ServerAuth | null>;
  logger: { warn: (message: string) => void };
  /** Where this machine's Codex and Claude Code logins and quota are read. */
  heterogeneousAgentCtr: {
    getClaudeCodeQuota: (params: {
      env?: Record<string, string>;
    }) => Promise<ClaudeCodeQuotaSnapshot>;
    getCodexQuota: () => Promise<CodexQuotaSnapshot>;
    listClaudeCodeAccounts: () => Promise<ClaudeCodeLocalAccount[]>;
  };
  /**
   * Registers this machine's one-time secret identity under a workspace share's own device id, so
   * the workspace can ask it for secrets too (the personal id is registered with the device row).
   */
  registerWorkspaceSecretIdentity?: (
    auth: ServerAuth,
    workspace: { deviceId: string; workspaceId: string },
  ) => Promise<void> | undefined;
  /** Stops the gateway runs whose process exited without settling them (`GatewayRunSettlement`). */
  sweepOrphanRuns?: () => Promise<unknown>;
}) => {
  const mutate = async (procedure: string, input: unknown, workspaceId?: string) => {
    const auth = await getServerAuth();
    // Throw rather than skip, so the reporter does not count it as delivered.
    if (!auth) throw new Error('signed out');
    await postLambdaMutation(procedure, input, auth, workspaceId);
  };

  // Every connection closes with the gateway toggle, and a workspace share's
  // device id stops matching this machine once it is unenrolled.
  const isActive = async ({ deviceId }: { deviceId: string }) =>
    gateway.getStatus() === 'connected' && (await gateway.matchesDeviceId(deviceId));

  const claudeLogins = new ClaudeLoginReporter({
    ingestSnapshot: (input, workspaceId) => mutate('agentQuota.ingestSnapshot', input, workspaceId),
    isActive,
    logger,
    sample: () =>
      sampleClaudeLogins({
        getQuota: ({ configDir }) =>
          heterogeneousAgentCtr.getClaudeCodeQuota(
            configDir ? { env: { CLAUDE_CONFIG_DIR: configDir } } : {},
          ),
        listLogins: () => heterogeneousAgentCtr.listClaudeCodeAccounts(),
      }),
    syncDeviceLogins: (input, workspaceId) =>
      mutate('agentQuota.syncDeviceLogins', input, workspaceId),
  });

  const codexLogins = new CodexLoginReporter({
    ingestSnapshot: (input, workspaceId) => mutate('agentQuota.ingestSnapshot', input, workspaceId),
    isActive,
    logger,
    sample: () => heterogeneousAgentCtr.getCodexQuota(),
    syncDeviceLogins: (input, workspaceId) =>
      mutate('agentQuota.syncDeviceLogins', input, workspaceId),
  });

  return async ({ deviceId, workspaceId }: { deviceId: string; workspaceId?: string }) => {
    void codexLogins.report({ deviceId, workspaceId });
    void claudeLogins.report({ deviceId, workspaceId });
    void sweepOrphanRuns?.().catch((error) => logger.warn(`Gateway run sweep failed: ${error}`));
    const auth = await getServerAuth();
    if (!auth) return;
    // Not awaited: it may touch the keychain on first use and logs its own failures.
    if (workspaceId) void registerWorkspaceSecretIdentity?.(auth, { deviceId, workspaceId });
    await requestWorktreeCleanupDrain({ deviceId, workspaceId }, auth);
  };
};
