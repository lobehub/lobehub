import type { LobeChatDatabase } from '@lobechat/database';

import {
  createAgentDirectChannel as openAgentDirectChannel,
  createDefaultChannel as openDefaultChannel,
} from '@/server/services/channel/defaultChannel';
import {
  deleteProjectKeepingChannels as deleteProjectWithChannels,
  leaveProjectChannels as leaveChannelsOfProject,
} from '@/server/services/channel/projectMembership';

export interface DefaultChannelParams {
  /** The main Agent of the new workspace or project. */
  agentId: string;
  db: LobeChatDatabase;
  projectId?: string;
  userId: string;
  workspaceId?: string;
}

export interface AgentDirectChannelParams {
  /** The Agent its creator just made. */
  agentId: string;
  db: LobeChatDatabase;
  userId: string;
  workspaceId?: string;
}

/**
 * Opens the conversation a person has with an Agent they just created. Best-effort: a failure is
 * reported and never fails the creation.
 */
export const createAgentDirectChannel = (params: AgentDirectChannelParams): Promise<void> =>
  openAgentDirectChannel(params);

/**
 * Opens the conversation a new workspace or project starts with. Best-effort: a failure is
 * reported and never fails the creation.
 */
export const createDefaultChannel = (params: DefaultChannelParams): Promise<void> =>
  openDefaultChannel(params);

/** Removes an Agent that leaves a project from the conversations of that project. */
export const leaveProjectChannels = (
  db: LobeChatDatabase,
  projectId: string,
  agentId: string,
): Promise<void> => leaveChannelsOfProject(db, projectId, agentId);

/**
 * Deletes a project through `remove` while keeping the conversations that belonged to it. Returns
 * what `remove` returned.
 */
export const deleteProjectKeepingChannels = <T>(
  db: LobeChatDatabase,
  projectId: string,
  remove: () => Promise<T | null>,
): Promise<T | null> => deleteProjectWithChannels(db, projectId, remove);
