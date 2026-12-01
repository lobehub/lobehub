import { CodexLoginReporter } from '@lobechat/device-control/codex-login-report';
import type { CodexQuotaSnapshot } from '@lobechat/heterogeneous-agents/quota';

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
 * - report this machine's Codex login, so a Codex account pool can route a run
 *   here, and keep reporting it while the app runs.
 *
 * Both are best-effort: anything missed waits for the next connect (or, for the
 * cleanups, the renderer's drain on startup).
 */
export const createGatewayConnectedHandler = ({
  gateway,
  getServerAuth,
  logger,
  sampleCodexQuota,
}: {
  gateway: Pick<GatewayConnectionService, 'getStatus' | 'matchesDeviceId'>;
  /** `null` when the desktop is signed out of its server. */
  getServerAuth: () => Promise<ServerAuth | null>;
  logger: { warn: (message: string) => void };
  sampleCodexQuota: () => Promise<CodexQuotaSnapshot>;
}) => {
  const mutate = async (procedure: string, input: unknown, workspaceId?: string) => {
    const auth = await getServerAuth();
    // Throw rather than skip, so the reporter does not count it as delivered.
    if (!auth) throw new Error('signed out');
    await postLambdaMutation(procedure, input, auth, workspaceId);
  };

  const codexLogins = new CodexLoginReporter({
    ingestSnapshot: (input, workspaceId) => mutate('agentQuota.ingestSnapshot', input, workspaceId),
    // Every connection closes with the gateway toggle, and a workspace share's
    // device id stops matching this machine once it is unenrolled.
    isActive: async ({ deviceId }) =>
      gateway.getStatus() === 'connected' && (await gateway.matchesDeviceId(deviceId)),
    logger,
    sample: sampleCodexQuota,
    syncDeviceLogins: (input, workspaceId) =>
      mutate('agentQuota.syncDeviceLogins', input, workspaceId),
  });

  return async ({ deviceId, workspaceId }: { deviceId: string; workspaceId?: string }) => {
    void codexLogins.report({ deviceId, workspaceId });
    const auth = await getServerAuth();
    if (auth) await requestWorktreeCleanupDrain({ deviceId, workspaceId }, auth);
  };
};
