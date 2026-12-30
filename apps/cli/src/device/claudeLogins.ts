import { listDefaultClaudeLogin } from '@lobechat/device-control/claude-code-account-routing';
import { getClaudeCodeQuota } from '@lobechat/device-control/claude-code-quota';
import {
  ClaudeLoginReporter,
  sampleClaudeLogins,
} from '@lobechat/device-control/claude-login-report';

import { createLambdaClient } from '../api/client';

type LambdaAuth = Parameters<typeof createLambdaClient>[0];

/**
 * Report this machine's default Claude Code login for each gateway connection,
 * so a Claude account pool can find the device signed in to an account and
 * rank it on fresh readings. A plain CLI device holds just the login `claude`
 * would use with the env this process inherits. `getAuth` is read per call
 * because `lh connect` refreshes its token mid-session.
 */
export const createClaudeLoginReporter = ({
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

  return new ClaudeLoginReporter({
    ingestSnapshot: (input, workspaceId) => lambda(workspaceId).ingestSnapshot.mutate(input),
    logger: { warn },
    sample: () =>
      sampleClaudeLogins({
        getQuota: () => getClaudeCodeQuota(),
        listLogins: () => listDefaultClaudeLogin(process.env),
      }),
    syncDeviceLogins: (input, workspaceId) => lambda(workspaceId).syncDeviceLogins.mutate(input),
  });
};
