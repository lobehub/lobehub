import type { LobeChatDatabase } from '@lobechat/database';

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
 * reported and never fails the creation. The default does nothing.
 */
export const createAgentDirectChannel = async (
  _params: AgentDirectChannelParams,
): Promise<void> => {};

/**
 * Opens the conversation a new workspace or project starts with. Best-effort: a failure is
 * reported and never fails the creation. The default does nothing.
 */
export const createDefaultChannel = async (_params: DefaultChannelParams): Promise<void> => {};

/**
 * Removes an Agent that leaves a project from the conversations of that project. The default does
 * nothing.
 */
export const leaveProjectChannels = async (
  _db: LobeChatDatabase,
  _projectId: string,
  _agentId: string,
): Promise<void> => {};

/**
 * Deletes a project through `remove` while keeping the conversations that belonged to it. Returns
 * what `remove` returned. The default only calls `remove`.
 */
export const deleteProjectKeepingChannels = <T>(
  _db: LobeChatDatabase,
  _projectId: string,
  remove: () => Promise<T | null>,
): Promise<T | null> => remove();
