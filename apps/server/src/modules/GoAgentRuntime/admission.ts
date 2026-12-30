import {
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

/** Whether this server starts new topics on the Go engine at the moment. */
export const admitsNewTopics = async () => !(await newTopicsClosed());

/**
 * Whether a topic that is created before its first turn takes the engine its agent is set to.
 * The client that creates it also sends to it, so it has to know that engine.
 */
export const followsAgentEngine = async (clientCapabilities?: readonly string[]) =>
  !!clientCapabilities?.includes('go-v1') && (await admitsNewTopics());
