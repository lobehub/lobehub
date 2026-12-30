import type { LobeChatDatabase } from '@lobechat/database';
import type { BuiltinSkill, BuiltinSkillManifest } from '@lobechat/types';

/**
 * Skills that only a business deployment offers, e.g. ones that teach a
 * connector, or ones a platform agent runs with.
 *
 * At runtime they behave like builtin skills: the server lists them in a run's
 * skill pool, `activateSkill` returns their content and the agent-document
 * file view shows them. Clients only see the ones
 * {@link listBusinessSkillManifests} returns, and a run only gets one when
 * {@link resolveBusinessConnectorSkillIds} offers it. The open-source build has
 * none.
 *
 * Loaded once per operation while its skill pool is built, and again on each
 * skill activation and skill file read, so implementations should cache.
 */
export const loadBusinessConnectorSkills = async (): Promise<BuiltinSkill[]> => [];

/**
 * The skills of {@link loadBusinessConnectorSkills} an agent's skill list shows,
 * so each agent can turn them off. Sent to the client, so never the content.
 * Leave out the ones that follow another switch, such as a connector's.
 */
export const listBusinessSkillManifests = async (): Promise<BuiltinSkillManifest[]> => [];

export interface BusinessConnectorSkillContext {
  /** The agent the run is for, so connectors resolve as they will in the run. */
  agentId?: string;
  /**
   * The `skills` of the platform agent this run executes (see
   * `@/business/server/platformAgents`); empty for any other agent.
   */
  agentSkillIds?: string[];
  /**
   * The run has the cloud sandbox tool (`lobe-cloud-sandbox`) enabled, where
   * connector CLIs are given the user's credentials.
   */
  cloudSandboxAvailable: boolean;
  db: LobeChatDatabase;
  /**
   * Whether the agent has the connector of `identifier` on: the same two-state
   * switch as any connector (`getConnectorMode`), so turning Feishu off on one
   * agent withholds its connector skill there only.
   */
  isConnectorEnabled: (identifier: string) => boolean;
  /** An Agent Share visitor's run, which executes as the creator. */
  isShareRun: boolean;
  /** The agent's skill activation mode; `manual` exposes only selected skills. */
  skillActivateMode?: 'auto' | 'manual';
  /** The user the run executes as. */
  userId: string;
  /** The workspace the run belongs to; connectors resolve in its scope. */
  workspaceId?: string;
}

export interface BusinessConnectorSkillIds {
  /** Skills this run gets in its pool without being turned on or selected. */
  offered: string[];
  /**
   * Skills dropped from this run's pool even when the agent turned them on or
   * the user selected them, because what they teach cannot work in this run.
   */
  withheld: string[];
}

/**
 * Decide which of {@link loadBusinessConnectorSkills} this run is offered or
 * withheld, e.g. from whether the user connected the connector a skill needs.
 * Called once per operation while its skill pool is built.
 */
export const resolveBusinessConnectorSkillIds = async (
  _ctx: BusinessConnectorSkillContext,
): Promise<BusinessConnectorSkillIds> => ({ offered: [], withheld: [] });
