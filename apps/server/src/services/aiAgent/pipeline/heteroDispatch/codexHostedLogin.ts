import { getCodexAppServerUnsupportedArgs } from '@lobechat/heterogeneous-agents/codexAppServerParams';
import type { AgentRunChatGPTTokensSecret, DeviceClient } from '@lobechat/types';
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

type IssuedCodexHostedLogin =
  { credential: { provider: 'codex'; secret: AgentRunChatGPTTokensSecret } } | { error: string };

export interface CodexHostedLoginDispatch {
  accountId: string;
  /** The connection that said it takes a hosted login; the run is pinned to it. */
  clientKinds?: DeviceClient[];
  /** Whether the device has a Codex login of its own, for a run that explicitly chose it. */
  isDeviceSignedIn: () => Promise<boolean>;
  /** The credential to send, or why this run cannot go out. */
  issue: () => Promise<IssuedCodexHostedLogin>;
  supportsCollaborationMode: boolean;
}

/** The login to send with a run, or why the run cannot go out. */
const issueCodexHostedLogin = async (
  service: CodexHostedLoginService,
  params: { args?: string[]; resume: boolean },
): Promise<IssuedCodexHostedLogin> => {
  // Only the app-server runtime takes the login, and it cannot honor these.
  const unsupported = getCodexAppServerUnsupportedArgs([...(params.args ?? [])], {
    resume: params.resume,
  });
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
};

/**
 * The login a Codex run in the cloud sandbox signs in with. Unlike a device, the sandbox has none
 * of its own to fall back to, so a run without one is refused here instead of failing in there.
 */
export const issueCodexSandboxLogin = async (
  deps: Pick<HeteroDispatchDeps, 'db' | 'userId'>,
  params: {
    heterogeneousProvider: HeteroDispatchInput['heterogeneousProvider'];
    resume: boolean;
  },
): Promise<{ accountId: string; secret: AgentRunChatGPTTokensSecret } | { error: string }> => {
  const service = new CodexHostedLoginService(deps.db, deps.userId);
  const account = await service.getAccount();
  if (!account) return { error: 'Sign in to Codex to run it in the cloud sandbox.' };

  const issued = await issueCodexHostedLogin(service, {
    args: params.heterogeneousProvider?.args,
    resume: params.resume,
  });
  return 'error' in issued ? issued : { accountId: account.id, secret: issued.credential.secret };
};

/**
 * The hosted ChatGPT login a Codex run may use, when its owner has one and the device can take it.
 * `undefined` leaves the run on the device's own login: another agent or device kind, API auth, a
 * share visitor (who must not spend the owner's subscription through this), nobody signed in, or a
 * client too old. A coding plan still wins: the caller only issues the login when there is none.
 */
export const prepareCodexHostedLogin = async (
  deps: Pick<HeteroDispatchDeps, 'db' | 'includeShareVisitor' | 'userId'>,
  params: {
    device?: {
      id: string;
      identitySource?: string | null;
      userId?: string;
      workspaceId?: string | null;
    } | null;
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
  if (deps.includeShareVisitor || !device) return;
  if ((device.workspaceId ?? undefined) !== params.deviceWorkspaceId) return;
  // Workspace visibility grants access to a computer, not the right to send it a login.
  if (!isManagedCloudDevice(device) && device.userId !== deps.userId) return;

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
    issue: () =>
      issueCodexHostedLogin(service, { args: heterogeneousProvider?.args, resume: params.resume }),
    supportsCollaborationMode: runtimes.includes(CODEX_COLLABORATION_MODE_RUNTIME),
  };
};
