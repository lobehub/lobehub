import { DEFAULT_SYSTEM_AGENT_CONFIG } from '@lobechat/const';
import type { UserSystemAgentConfigKey } from '@lobechat/types';
import debug from 'debug';

import type { LobeChatDatabase } from '@/database/type';
import { resolveProviderRelay } from '@/server/modules/AgentRuntime/llmRelay/resolveLlmExecutionSite';
import { hasProviderConnection } from '@/server/modules/ModelRuntime';

const log = debug('lobe-server:system-agent:workspace-model');

interface ResolveWorkspaceModelParams {
  db: LobeChatDatabase;
  model: string;
  provider: string;
  taskKey: UserSystemAgentConfigKey;
  userId: string;
  workspaceId?: string | null;
}

/**
 * The Service Model settings are personal and follow the user into every
 * workspace, but provider keys are saved per workspace. A model picked with the
 * user's own key therefore cannot run in a workspace without that key, and every
 * call failed with `InvalidProviderAPIKey`. Use the system default there instead.
 *
 * The personal space keeps the choice: a missing key there is the user's to fix.
 * So does a key that exists but is refused, which must stay visible.
 */
export const resolveWorkspaceModel = async ({
  db,
  model,
  provider,
  taskKey,
  userId,
  workspaceId,
}: ResolveWorkspaceModelParams): Promise<{ model: string; provider: string }> => {
  const defaults = DEFAULT_SYSTEM_AGENT_CONFIG[taskKey];
  if (!workspaceId || provider === defaults.provider) return { model, provider };

  if (await hasProviderConnection(db, userId, provider, workspaceId)) return { model, provider };
  // A local model has no key either: it runs on the user's device.
  if (await resolveProviderRelay({ db, provider, userId, workspaceId })) return { model, provider };

  log('%s: %s is not set up in workspace %s, using default', taskKey, provider, workspaceId);
  return { model: defaults.model, provider: defaults.provider };
};
