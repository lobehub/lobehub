import type { LobeChatDatabase } from '@/database/type';

import type { ChildLauncher } from './children';
import type { HostOperation } from './operation';
import type { HostServices } from './toolHost';
import type { FollowUps } from './turnEvents';

/** What the host needs from the code that assembles and starts turns. */
export interface HostDependencies {
  children: ChildLauncher;
  followUps: FollowUps;
  refreshMaterials?: HostServices['refreshMaterials'];
}

const notStarted = () => Promise.reject(new Error('Child turns cannot start on this engine yet'));

/** Loaded late, because starting a turn reaches most of the server. */
const agentService = async (db: LobeChatDatabase, { userId, workspaceId }: HostOperation) => {
  const { AiAgentService } = await import('../../aiAgent');
  return new AiAgentService(db, userId, { workspaceId: workspaceId ?? undefined });
};

export const hostDependencies = (db: LobeChatDatabase): HostDependencies => ({
  children: {
    cancelSubAgent: notStarted,
    startMember: notStarted,
    startSubAgent: notStarted,
  },
  followUps: {
    deliverBackgroundResults: async (operation, params) => {
      await (await agentService(db, operation)).deliverBackgroundSubAgentResults(params);
    },
    startNext: async (operation, scope) => {
      const service = await agentService(db, operation);
      await service.startQueuedFollowUp({ operationId: operation.id, scope });
    },
  },
});
