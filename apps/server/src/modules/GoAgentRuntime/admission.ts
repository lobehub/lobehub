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
 * What a new topic may do about engines at the moment: `false` when this server starts none on the
 * Go engine, otherwise the shares of the rollout. One that is created before its first turn takes
 * the engine its agent is set to then, whichever client creates it.
 */
export const admitsNewTopics = async (): Promise<HarnessRollout | false> =>
  (await newTopicsClosed()) ? false : agentRuntimeRollout();
