import { isLoopOpenForNewTopics } from '@/business/server/agent-run/loopAccess';

import { readLoopDeployment } from './configuration';

/** Whether this server binds new topics to the Go engine at the moment. */
export const admitsNewTopics = async () =>
  !!readLoopDeployment() && (await isLoopOpenForNewTopics());

/**
 * Whether a topic that is created before its first turn takes the engine its agent is set to.
 * The client that creates it also sends to it, so it has to know that engine.
 */
export const followsAgentEngine = async (clientCapabilities?: readonly string[]) =>
  !!clientCapabilities?.includes('go-v1') && (await admitsNewTopics());
