import { type HarnessRollout, NO_ROLLOUT } from '@lobechat/const/harness';

import {
  agentRuntimeRollout,
  isAgentRuntimeOpenForNewTopics,
  isAgentRuntimeSwitchUnreadable,
} from '@/business/server/agent-run/agentRuntimeAccess';

import { readGoAgentRuntimeDeployment } from './configuration';

/**
 * Why this server starts no new topic on the Go engine at the moment, if it does not. For existing
 * topics see `engineJudge`.
 */
export const newTopicsClosed = async () => {
  if (!readGoAgentRuntimeDeployment()) return 'not_deployed';
  if (await isAgentRuntimeOpenForNewTopics()) return;
  return isAgentRuntimeSwitchUnreadable() ? 'switch_unreadable' : 'switch_off';
};

/** The shares of the rollout, none while this server starts nothing on the Go engine. */
export const openRollout = async (): Promise<HarnessRollout> =>
  (await newTopicsClosed()) ? NO_ROLLOUT : agentRuntimeRollout();

/**
 * What a new topic may do about engines at the moment, see `FollowAgentEngine`: `false` when this
 * server starts none on the Go engine.
 */
export const admitsNewTopics = async (): Promise<HarnessRollout | false> =>
  (await newTopicsClosed()) ? false : agentRuntimeRollout();

/**
 * Whether a topic that is created before its first turn takes the engine its agent is set to.
 * The client that creates it also sends to it, so it has to know that engine.
 */
export const followsAgentEngine = async (
  clientCapabilities?: readonly string[],
): Promise<HarnessRollout | false> =>
  !!clientCapabilities?.includes('go-v1') && (await admitsNewTopics());
