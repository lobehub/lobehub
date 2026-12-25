import type { LobeAgentConfig } from '@lobechat/types';

export type AgentModelDefaults = Partial<Pick<LobeAgentConfig, 'model' | 'provider'>>;
export type PersonalAgentDefaults = AgentModelDefaults;

/**
 * Business extension point for account-level Agent defaults in personal scope.
 * They apply above the server default and below the user's own default Agent
 * settings. The default implementation adds none.
 */
export const getPersonalAgentDefaults = async (
  _userId: string,
): Promise<PersonalAgentDefaults | undefined> => undefined;

/**
 * Business extension point for workspace-level Agent defaults.
 * They apply above the server default and below the Agent's own config,
 * without inheriting any member's personal defaults. The default implementation adds none.
 */
export const getWorkspaceAgentDefaults = async (
  _workspaceId: string,
  _userId: string,
): Promise<AgentModelDefaults | undefined> => undefined;
