import { getCodexAppServerUnsupportedArgs } from '@lobechat/heterogeneous-agents/codexAppServerParams';
import type { AgentRunCredential, DeviceClient } from '@lobechat/types';
import {
  CODEX_COLLABORATION_MODE_RUNTIME,
  CODEX_HOSTED_LOGIN_RUNTIME,
  isManagedCloudDevice,
} from '@lobechat/types';
import debug from 'debug';

import {
  CodexHostedLoginExpiredError,
  CodexHostedLoginService,
} from '@/server/services/codexHostedLogin';
import { isCodexSignedInOnDevice } from '@/server/services/codexHostedLogin/deviceLogin';

import { type AgentRunSystemInfoRead, probeAgentRunRuntimes } from '../codexDeviceRuntime';
import type { HeteroDispatchDeps, HeteroDispatchInput } from './types';

const log = debug('lobe-server:ai-agent-service');

export interface CodexHostedLoginDispatch {
  accountId: string;
  /** The connection that said it takes a hosted login; the run is pinned to it. */
  clientKinds?: DeviceClient[];
  /** Whether the device has a Codex login of its own, for a run that explicitly chose it. */
  isDeviceSignedIn: () => Promise<boolean>;
  /** The credential to send, or why this run cannot go out. */
  issue: () => Promise<{ credential: AgentRunCredential } | { error: string }>;
  supportsCollaborationMode: boolean;
}

/**
 * The hosted ChatGPT login a Codex run may use, when its owner has one and the device can take it.
 * `undefined` leaves the run on the device's own login: another agent or device kind, API auth, a
 * share visitor (who must not spend the owner's subscription through this), nobody signed in, or a
 * client too old. A coding plan still wins: the caller only issues the login when there is none.
 */
export const prepareCodexHostedLogin = async (
  deps: Pick<HeteroDispatchDeps, 'db' | 'includeShareVisitor' | 'userId'>,
  params: {
    device?: { id: string; identitySource?: string | null } | null;
    /** The workspace the device belongs to; absent for a personal one. */
    deviceWorkspaceId?: string;
    heteroType: HeteroDispatchInput['heteroType'];
    heterogeneousProvider: HeteroDispatchInput['heterogeneousProvider'];
    readSystemInfo: (clientKinds: DeviceClient[]) => Promise<AgentRunSystemInfoRead>;
    resume: boolean;
  },
): Promise<CodexHostedLoginDispatch | undefined> => {
  const { device, heteroType, heterogeneousProvider } = params;
  if (heteroType !== 'codex' || heterogeneousProvider?.authMode === 'api') return;
  if (deps.includeShareVisitor || !device || !isManagedCloudDevice(device)) return;

  const service = new CodexHostedLoginService(deps.db, deps.userId);
  const account = await service.getAccount();
  if (!account) return;

  const { clientKinds, runtimes } = await probeAgentRunRuntimes(params.readSystemInfo);
  if (!runtimes?.includes(CODEX_HOSTED_LOGIN_RUNTIME)) {
    log('execAgent: the device cannot take a hosted Codex login');
    return;
  }

  return {
    accountId: account.id,
    clientKinds,
    isDeviceSignedIn: () =>
      isCodexSignedInOnDevice(
        deps.db,
        { userId: deps.userId, workspaceId: params.deviceWorkspaceId },
        device.id,
      ),
    issue: async () => {
      // Only the app-server runtime takes the login, and it cannot honor these.
      const unsupported = getCodexAppServerUnsupportedArgs(
        [...(heterogeneousProvider?.args ?? [])],
        {
          resume: params.resume,
        },
      );
      if (unsupported.length > 0)
        return {
          error: `Your Codex login kept by LobeHub does not work with these custom arguments: ${unsupported.join(' ')}. Remove them from the agent's settings and try again.`,
        };
      try {
        const secret = await service.issueRunSecret();
        if (!secret) return { error: new CodexHostedLoginExpiredError().message };
        return { credential: { provider: 'codex', secret } };
      } catch (error) {
        if (error instanceof CodexHostedLoginExpiredError) return { error: error.message };
        log('execAgent: hosted Codex login failed: %O', error);
        return { error: 'Could not read your Codex login. Try again in a moment.' };
      }
    },
    supportsCollaborationMode: runtimes.includes(CODEX_COLLABORATION_MODE_RUNTIME),
  };
};
