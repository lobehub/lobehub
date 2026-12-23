import { getCodexQuota } from '@lobechat/device-control';
import { CodexLoginReporter } from '@lobechat/device-control/codex-login-report';

import { createLambdaClient } from '../api/client';

type LambdaAuth = Parameters<typeof createLambdaClient>[0];

/**
 * Report this machine's Codex login for each gateway connection, so a Codex
 * account pool can find the device signed in to an account. `getAuth` is read
 * per call because `lh connect` refreshes its token mid-session;
 * `connectionWorkspaceId` scopes the main connection (`lh connect --workspace`),
 * while a share connection reports in its own workspace.
 */
export const createCodexLoginReporter = ({
  connectionWorkspaceId,
  getAuth,
  warn,
}: {
  connectionWorkspaceId?: string;
  getAuth: () => LambdaAuth;
  warn: (message: string) => void;
}) => {
  const lambda = (workspaceId?: string) =>
    createLambdaClient(getAuth(), workspaceId ?? connectionWorkspaceId).agentQuota;

  return new CodexLoginReporter({
    ingestSnapshot: (input, workspaceId) => lambda(workspaceId).ingestSnapshot.mutate(input),
    logger: { warn },
    // The default login: `$CODEX_HOME` from this process, else `~/.codex`.
    sample: () => getCodexQuota(),
    syncDeviceLogins: (input, workspaceId) => lambda(workspaceId).syncDeviceLogins.mutate(input),
  });
};
