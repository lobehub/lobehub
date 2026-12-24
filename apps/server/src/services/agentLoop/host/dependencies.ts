import type { LobeChatDatabase } from '@/database/type';

import { childLauncher } from '../start/children';
import { materialsMerger, materialsRefresher } from '../start/refresh';
import type { ChildLauncher } from './children';
import type { HostOperation } from './operation';
import type { MergeMaterials, RefreshMaterials } from './refresh';
import type { FollowUps } from './turnEvents';

/** What the host needs from the code that assembles and starts turns. */
export interface HostDependencies {
  children: ChildLauncher;
  followUps: FollowUps;
  mergeMaterials?: MergeMaterials;
  refreshMaterials?: RefreshMaterials;
}

/** Loaded late, because starting a turn reaches most of the server. */
const agentService = async (db: LobeChatDatabase, { userId, workspaceId }: HostOperation) => {
  const { AiAgentService } = await import('../../aiAgent');
  return new AiAgentService(db, userId, { workspaceId: workspaceId ?? undefined });
};

export const hostDependencies = (db: LobeChatDatabase): HostDependencies => ({
  children: childLauncher(db),
  followUps: {
    deliverBackgroundResults: async (operation, params) => {
      await (await agentService(db, operation)).deliverBackgroundSubAgentResults(params);
    },
    startNext: async (operation, scope) => {
      const service = await agentService(db, operation);
      await service.startQueuedFollowUp({ operationId: operation.id, scope });
    },
  },
  mergeMaterials: materialsMerger(db),
  refreshMaterials: materialsRefresher(db),
});
