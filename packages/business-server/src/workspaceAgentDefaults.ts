import type { LobeAgentConfig } from '@lobechat/types';

export type WorkspaceAgentDefaults = Partial<Pick<LobeAgentConfig, 'model' | 'provider'>>;

/**
 * Business extension point for workspace-level Agent defaults.
 * They apply above the server default and below the Agent's own config,
 * without inheriting any member's personal defaults. The default implementation adds none.
 */
export const getWorkspaceAgentDefaults = async (
  _workspaceId: string,
  _userId: string,
): Promise<WorkspaceAgentDefaults | undefined> => undefined;
